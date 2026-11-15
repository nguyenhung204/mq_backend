import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum BackupType {
  FULL = 'FULL',
}

export enum BackupStatus {
  QUEUED = 'QUEUED',
  RUNNING = 'RUNNING',
  SUCCESS = 'SUCCESS',
  FAILED = 'FAILED',
}

@Entity({ name: 'backups' })
@Index('idx_backups_status', ['status'])
export class Backup {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'backup_type', type: 'varchar', length: 16 })
  backupType: BackupType;

  @Column({ type: 'varchar', length: 16 })
  status: BackupStatus;

  @Column({ name: 'storage_key', type: 'varchar', length: 512, nullable: true })
  storageKey: string | null;

  @Column({ name: 'file_name', type: 'varchar', length: 255, nullable: true })
  fileName: string | null;

  @Column({ name: 'file_size', type: 'bigint', nullable: true })
  fileSize: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  checksum: string | null;

  @Column({ type: 'smallint', default: 0 })
  progress: number;

  @Column({ name: 'postgres_version', type: 'varchar', length: 255, nullable: true })
  postgresVersion: string | null;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;

  @Index()
  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  /** R6: created by the daily 23:00 (Asia/Taipei) job; only these are ever pruned. */
  @Column({ type: 'boolean', default: false })
  scheduled: boolean;

  /** R6: the stored file of an old scheduled backup was deleted at this time. */
  @Column({ name: 'pruned_at', type: 'timestamptz', nullable: true })
  prunedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  error: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
