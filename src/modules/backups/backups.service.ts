import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import {
  BackupAlreadyInProgressException,
  BackupNotFoundException,
  BackupPartialUnsupportedException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { StorageService } from '../../infra/storage/storage.service';
import { CreateBackupDto } from './dto/create-backup.dto';
import { Backup, BackupStatus, BackupType } from './entities/backup.entity';

export const DB_BACKUP_QUEUE = 'db-backup';
export const DB_BACKUP_JOB = 'full-backup';

@Injectable()
export class BackupsService {
  constructor(
    @InjectRepository(Backup)
    private readonly backups: Repository<Backup>,
    @InjectQueue(DB_BACKUP_QUEUE)
    private readonly queue: Queue<{ backupId: string }>,
    private readonly storage: StorageService,
    private readonly audit: AuditLogger,
  ) {}

  async create(actorId: string, dto: CreateBackupDto): Promise<Backup> {
    if (dto.backupType !== BackupType.FULL) {
      throw new BackupPartialUnsupportedException();
    }

    const active = await this.backups.findOne({
      where: [{ status: BackupStatus.QUEUED }, { status: BackupStatus.RUNNING }],
      order: { createdAt: 'DESC' },
    });
    if (active) {
      throw new BackupAlreadyInProgressException(active);
    }

    const backup = this.backups.create({
      backupType: BackupType.FULL,
      status: BackupStatus.QUEUED,
      progress: 0,
      createdBy: actorId,
    });
    await this.backups.save(backup);

    try {
      await this.queue.add(DB_BACKUP_JOB, { backupId: backup.id });
    } catch (err) {
      backup.status = BackupStatus.FAILED;
      backup.error = this.errorMessage(err);
      backup.finishedAt = new Date();
      await this.backups.save(backup);
      throw err;
    }

    this.audit.info({
      action: 'admin.backup.created',
      actorId,
      resourceType: 'backup',
      resourceId: backup.id,
      meta: { backupType: backup.backupType },
    });
    return backup;
  }

  async list(): Promise<Backup[]> {
    return this.backups.find({ order: { createdAt: 'DESC' } });
  }

  async get(id: string): Promise<Backup> {
    const backup = await this.backups.findOneBy({ id });
    if (!backup) {
      throw new BackupNotFoundException();
    }
    return backup;
  }

  async getDownload(actorId: string, id: string) {
    const backup = await this.get(id);
    if (backup.status !== BackupStatus.SUCCESS || !backup.storageKey) {
      throw new BackupNotFoundException();
    }
    const stream = await this.storage.getObjectStream(backup.storageKey);
    this.audit.info({
      action: 'admin.backup.downloaded',
      actorId,
      resourceType: 'backup',
      resourceId: backup.id,
    });
    return { backup, stream };
  }

  async updateProgress(
    id: string,
    progress: number,
    status?: BackupStatus,
  ): Promise<void> {
    await this.backups.update(id, {
      progress,
      ...(status ? { status } : {}),
    });
  }

  async markRunning(id: string, postgresVersion: string | null): Promise<Backup> {
    const backup = await this.get(id);
    backup.status = BackupStatus.RUNNING;
    backup.progress = 10;
    backup.startedAt = new Date();
    backup.postgresVersion = postgresVersion;
    backup.error = null;
    await this.backups.save(backup);
    this.audit.info({
      action: 'admin.backup.started',
      actorId: backup.createdBy,
      resourceType: 'backup',
      resourceId: backup.id,
    });
    return backup;
  }

  async markSuccess(
    id: string,
    values: Pick<Backup, 'storageKey' | 'fileName' | 'fileSize' | 'checksum'>,
  ): Promise<void> {
    const backup = await this.get(id);
    Object.assign(backup, values, {
      status: BackupStatus.SUCCESS,
      progress: 100,
      finishedAt: new Date(),
      error: null,
    });
    await this.backups.save(backup);
    this.audit.info({
      action: 'admin.backup.completed',
      actorId: backup.createdBy,
      resourceType: 'backup',
      resourceId: backup.id,
      meta: { fileSize: backup.fileSize, checksum: backup.checksum },
    });
  }

  async markFailed(id: string, err: unknown): Promise<void> {
    const backup = await this.get(id);
    backup.status = BackupStatus.FAILED;
    backup.finishedAt = new Date();
    backup.error = this.errorMessage(err);
    await this.backups.save(backup);
    this.audit.error({
      action: 'admin.backup.failed',
      actorId: backup.createdBy,
      resourceType: 'backup',
      resourceId: backup.id,
      reason: backup.error,
      err,
    });
  }

  private errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
