import { Processor, WorkerHost } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Job } from 'bullmq';
import * as archiver from 'archiver';
import { createHash } from 'crypto';
import { createWriteStream } from 'fs';
import { mkdir, readFile, rm, stat } from 'fs/promises';
import { basename, join } from 'path';
import { promisify } from 'util';
import { execFile } from 'child_process';
import { RedisKeys } from '../../common/constants/redis-keys';
import { RedisService } from '../../infra/redis/redis.service';
import { StorageService } from '../../infra/storage/storage.service';
import { DB_BACKUP_QUEUE, BackupsService } from './backups.service';

const execFileAsync = promisify(execFile);

/**
 * S2: the write-freeze flag must expire on its own if the worker crashes
 * mid-backup, otherwise every write (login included) would 503 until someone
 * clears Redis by hand. A heartbeat refreshes it while the backup runs.
 */
export const MAINTENANCE_FLAG_TTL_SECONDS = 120;
export const MAINTENANCE_HEARTBEAT_MS = 30_000;

@Processor(DB_BACKUP_QUEUE, { concurrency: 1 })
export class BackupsProcessor extends WorkerHost {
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
    const tempDir = join('/tmp/mq-backup', backupId);
    let heartbeat: NodeJS.Timeout | undefined;
    let lastBeat: Promise<unknown> = Promise.resolve();

    try {
      await this.setMaintenanceFlag(backupId);
      heartbeat = setInterval(() => {
        lastBeat = this.setMaintenanceFlag(backupId).catch(() => undefined);
      }, MAINTENANCE_HEARTBEAT_MS);
      heartbeat.unref?.();
      const postgresVersion = await this.getPostgresVersion();
      await this.backups.markRunning(backupId, postgresVersion);

      await mkdir(tempDir, { recursive: true });
      const dumpPath = join(tempDir, 'database.dump');
      await execFileAsync('pg_dump', [
        `--dbname=${this.config.getOrThrow<string>('databaseUrl')}`,
        '--format=custom',
        `--file=${dumpPath}`,
      ]);
      await this.backups.updateProgress(backupId, 40);

      const archivePath = join(tempDir, 'backup.zip');
      await this.createArchive(dumpPath, archivePath);
      await this.backups.updateProgress(backupId, 70);

      const archive = await readFile(archivePath);
      const archiveStat = await stat(archivePath);
      const checksum = createHash('sha256').update(archive).digest('hex');
      const now = new Date();
      const storageKey = `backups/${now.getUTCFullYear()}/${String(
        now.getUTCMonth() + 1,
      ).padStart(2, '0')}/${backupId}.zip`;
      await this.backups.updateProgress(backupId, 90);
      await this.storage.uploadObject(storageKey, archive, 'application/zip');

      await this.backups.markSuccess(backupId, {
        storageKey,
        fileName: `backup-${backupId}.zip`,
        fileSize: String(archiveStat.size),
        checksum,
      });
    } catch (err) {
      await this.backups.markFailed(backupId, err);
      throw err;
    } finally {
      if (heartbeat) {
        clearInterval(heartbeat);
      }
      try {
        // a refresh already in flight must land before the delete, or it
        // would re-arm the flag for a full TTL after the backup ended
        await lastBeat;
        await this.redis.del(RedisKeys.maintenanceWrites);
      } finally {
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  }

  private async setMaintenanceFlag(backupId: string): Promise<void> {
    await this.redis.raw.set(
      RedisKeys.maintenanceWrites,
      backupId,
      'EX',
      MAINTENANCE_FLAG_TTL_SECONDS,
    );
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
