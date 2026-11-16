import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import * as archiver from 'archiver';
import { createHash } from 'crypto';
import { createReadStream, createWriteStream } from 'fs';
import { mkdtemp, rm, stat } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { RedisKeys } from '../../common/constants/redis-keys';
import { RedisService } from '../../infra/redis/redis.service';
import { StorageService } from '../../infra/storage/storage.service';
import { DB_BACKUP_QUEUE, BackupNotActiveError, BackupsService } from './backups.service';
import { BackupStatus } from './entities/backup.entity';
import { buildPgEnv } from './pg-env';

const execFileAsync = promisify(execFile);

/**
 * S2: the write-freeze flag must expire on its own if the worker crashes
 * mid-backup, otherwise every write (login included) would 503 until someone
 * clears Redis by hand. A heartbeat refreshes it while the backup runs.
 */
export const MAINTENANCE_FLAG_TTL_SECONDS = 120;
export const MAINTENANCE_HEARTBEAT_MS = 30_000;
/** X-06: refuse dumps/archives above this size (env BACKUP_MAX_BYTES, default 20 GiB). */
export const DEFAULT_BACKUP_MAX_BYTES = 20 * 1024 ** 3;

/** BACKUP_MAX_BYTES: a positive integer; anything else falls back with a warning. */
export function parseBackupMaxBytes(raw: string | undefined): {
  bytes: number;
  warning?: string;
} {
  if (raw === undefined || raw.trim() === '') return { bytes: DEFAULT_BACKUP_MAX_BYTES };
  const n = /^\d{1,15}$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
  if (Number.isSafeInteger(n) && n > 0) return { bytes: n };
  return {
    bytes: DEFAULT_BACKUP_MAX_BYTES,
    warning: `BACKUP_MAX_BYTES=${JSON.stringify(raw)} is invalid (positive integer required); using ${DEFAULT_BACKUP_MAX_BYTES}`,
  };
}

/** How often the dump file is measured while pg_dump runs. */
export const DUMP_SIZE_POLL_MS = 2_000;

/** Raised when a dump/archive exceeds the cap; the message is safe to show. */
export class BackupTooLargeError extends Error {
  constructor(what: string, size: number, cap: number) {
    super(`Backup ${what} is ${size} bytes, above the ${cap} byte cap (BACKUP_MAX_BYTES)`);
    this.name = 'BackupTooLargeError';
  }
}

/**
 * What an admin sees in backups.error. The real cause (pg_dump stderr with
 * host/user, S3 errors) stays in `cause` and only reaches the server log.
 */
export class BackupFailure extends Error {
  constructor(publicMessage: string, cause: unknown) {
    super(publicMessage);
    this.name = 'BackupFailure';
    (this as { cause?: unknown }).cause = cause;
  }
}

const PUBLIC_FAILURE: Record<string, string> = {
  start: 'Backup failed before the dump started (details are in the server log)',
  dump: 'pg_dump failed (details are in the server log)',
  archive: 'Creating the backup archive failed (details are in the server log)',
  upload: 'Uploading the backup to storage failed (details are in the server log)',
};

/** The private temp dir must be ours and closed to group/other. */
export function assertPrivateDir(st: { mode?: number; uid?: number }): void {
  if (typeof st.mode === 'number' && (st.mode & 0o077) !== 0) {
    throw new Error('Backup temp dir is accessible to other users');
  }
  if (
    typeof st.uid === 'number' &&
    typeof process.getuid === 'function' &&
    st.uid !== process.getuid()
  ) {
    throw new Error('Backup temp dir is not owned by the worker user');
  }
}

/**
 * Maintenance flag = Redis key holding the id of the backup that froze writes. Both scripts
 * are owner-aware so a worker never clobbers or deletes the flag of another (newer) backup:
 * SET only when the key is absent or already holds this backup's id; DEL only when it holds it.
 */
export const MAINTENANCE_SET_SCRIPT =
  "local v = redis.call('GET', KEYS[1]); if v == false or v == ARGV[1] then redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2])); return 1 end; return 0";
export const MAINTENANCE_DEL_SCRIPT =
  "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end; return 0";

@Processor(DB_BACKUP_QUEUE, { concurrency: 1 })
export class BackupsProcessor extends WorkerHost {
  private readonly logger = new Logger(BackupsProcessor.name);

  constructor(
    private readonly backups: BackupsService,
    private readonly redis: RedisService,
    private readonly storage: StorageService,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async process(job: Job<{ backupId: string }>): Promise<void> {
    const { backupId } = job.data;
    let tempDir: string | undefined;
    let stage = 'start';
    let heartbeat: NodeJS.Timeout | undefined;
    let lastBeat: Promise<unknown> = Promise.resolve();
    const { bytes: maxBytes, warning } = parseBackupMaxBytes(process.env.BACKUP_MAX_BYTES);
    if (warning) this.logger.warn(warning);

    try {
      if (!(await this.setMaintenanceFlag(backupId))) {
        this.logger.warn(`Maintenance flag is held by another backup; backup ${backupId} does not take it over`);
      }
      heartbeat = setInterval(() => {
        lastBeat = this.setMaintenanceFlag(backupId).catch(() => undefined);
      }, MAINTENANCE_HEARTBEAT_MS);
      heartbeat.unref?.();
      const postgresVersion = await this.getPostgresVersion();
      await this.backups.markRunning(backupId, postgresVersion);

      // mkdtemp: unique, created 0700 under the OS temp dir (no shared fixed parent)
      tempDir = await mkdtemp(join(tmpdir(), `mq-backup-${backupId}-`));
      assertPrivateDir(await stat(tempDir));
      const dumpPath = join(tempDir, 'database.dump');
      stage = 'dump';
      // Credentials travel in the child's environment only, never in argv.
      await this.runPgDump(
        dumpPath,
        buildPgEnv(this.config.getOrThrow<string>('databaseUrl')),
        maxBytes,
      );
      this.assertWithinCap((await stat(dumpPath)).size, 'dump', maxBytes);
      await this.backups.updateProgress(backupId, 40);

      stage = 'archive';
      const archivePath = join(tempDir, 'backup.zip');
      await this.createArchive(dumpPath, archivePath);
      await this.backups.updateProgress(backupId, 70);

      // Everything below streams from the temp file: the archive is never
      // held in memory.
      const archiveStat = await stat(archivePath);
      this.assertWithinCap(archiveStat.size, 'archive', maxBytes);
      const checksum = await this.hashFile(archivePath);
      const now = new Date();
      const storageKey = `backups/${now.getUTCFullYear()}/${String(
        now.getUTCMonth() + 1,
      ).padStart(2, '0')}/${backupId}.zip`;
      await this.backups.updateProgress(backupId, 90);
      stage = 'upload';
      const body = createReadStream(archivePath);
      try {
        await this.storage.uploadObjectStream(
          storageKey,
          body,
          'application/zip',
          archiveStat.size,
        );
      } finally {
        body.destroy(); // never leave the fd to the GC when the upload rejects
      }

      const recorded = await this.backups.markSuccess(backupId, {
        storageKey,
        fileName: `backup-${backupId}.zip`,
        fileSize: String(archiveStat.size),
        checksum,
      });
      if (!recorded) {
        // The row was closed meanwhile. The object key is derived from the backup id, so an
        // overlapping duplicate run of the SAME backup may have recorded this very key: re-read
        // the row and delete only an object that is not the recorded one.
        const current = await this.backups.get(backupId).catch(() => null);
        if (current?.status === BackupStatus.SUCCESS && current.storageKey === storageKey) {
          this.logger.warn(`Backup ${backupId} was already recorded with ${storageKey}; keeping the object`);
        } else {
          this.logger.warn(`Backup ${backupId} row was closed; deleting the uploaded object ${storageKey}`);
          await this.storage.deleteObject(storageKey).catch((delErr: unknown) => {
            this.logger.error(`Could not delete the orphaned backup object ${storageKey}: ${String(delErr)}`);
          });
        }
      }
    } catch (err) {
      if (err instanceof BackupNotActiveError) {
        // reaped as stuck: another backup may be running now, so do nothing (no retry, no overwrite)
        this.logger.warn(`Backup ${backupId} row is no longer active; worker stops`);
        return;
      }
      const safe =
        err instanceof BackupTooLargeError
          ? err
          : new BackupFailure(PUBLIC_FAILURE[stage] ?? PUBLIC_FAILURE.start, err);
      await this.backups.markFailed(backupId, safe);
      throw err;
    } finally {
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      try {
        // a refresh already in flight must land before the delete, or it
        // would re-arm the flag for a full TTL after the backup ended
        await lastBeat;
        // only if it still holds OUR id: a newer backup's flag is never deleted
        await this.redis.raw.eval(MAINTENANCE_DEL_SCRIPT, 1, RedisKeys.maintenanceWrites, backupId);
      } finally {
        if (tempDir) await rm(tempDir, { recursive: true, force: true });
      }
    }
  }

  /**
   * pg_dump writes the file itself; the file is measured every
   * DUMP_SIZE_POLL_MS and the child is killed as soon as it passes the cap,
   * so a runaway dump cannot fill the disk. Overshoot is at most one poll
   * interval of write throughput.
   */
  private runPgDump(dumpPath: string, env: NodeJS.ProcessEnv, cap: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let tooLarge = 0;
      const ref: { child?: ReturnType<typeof execFile> } = {};
      const poll = setInterval(() => {
        stat(dumpPath)
          .then((st) => {
            if (st.size > cap && !tooLarge) {
              tooLarge = st.size;
              ref.child?.kill?.('SIGKILL');
            }
          })
          .catch(() => undefined);
      }, DUMP_SIZE_POLL_MS);
      poll.unref?.();
      ref.child = execFile(
        'pg_dump',
        ['--format=custom', `--file=${dumpPath}`],
        { env },
        (err) => {
          clearInterval(poll);
          if (tooLarge) reject(new BackupTooLargeError('dump', tooLarge, cap));
          else if (err) reject(err as Error);
          else resolve();
        },
      );
    });
  }

  /** True when the flag now holds this backup's id (absent or already ours), false when another backup holds it. */
  private async setMaintenanceFlag(backupId: string): Promise<boolean> {
    const res = await this.redis.raw.eval(
      MAINTENANCE_SET_SCRIPT,
      1,
      RedisKeys.maintenanceWrites,
      backupId,
      String(MAINTENANCE_FLAG_TTL_SECONDS),
    );
    return Number(res) === 1;
  }

  private assertWithinCap(size: number, what: string, cap: number): void {
    if (size > cap) throw new BackupTooLargeError(what, size, cap);
  }

  private hashFile(path: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = createHash('sha256');
      createReadStream(path)
        .on('error', reject)
        .on('data', (chunk) => hash.update(chunk))
        .on('end', () => resolve(hash.digest('hex')));
    });
  }

  private async getPostgresVersion(): Promise<string | null> {
    try {
      const { stdout } = await execFileAsync('pg_dump', ['--version']);
      return stdout.trim() || null;
    } catch {
      return null;
    }
  }

  private createArchive(source: string, destination: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const output = createWriteStream(destination);
      const archive = new archiver.ZipArchive({ zlib: { level: 9 } });

      output.on('close', resolve);
      output.on('error', reject);
      archive.on('error', reject);
      archive.pipe(output);
      archive.file(source, { name: basename(source) });
      void archive.finalize();
    });
  }
}
