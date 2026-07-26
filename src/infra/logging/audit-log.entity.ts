import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export type AuditLogLevel = 'info' | 'warn' | 'error';
export type AuditLogOutcome = 'success' | 'failure' | 'denied';

@Entity({ name: 'audit_logs' })
export class AuditLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @CreateDateColumn({ name: 'ts', type: 'timestamptz' })
  ts: Date;

  @Column({ type: 'varchar', length: 10 })
  level: AuditLogLevel;

  @Index()
  @Column({ type: 'varchar', length: 120 })
  action: string;

  @Column({ type: 'varchar', length: 20 })
  outcome: AuditLogOutcome;

  @Index()
  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId: string | null;

  @Index()
  @Column({ name: 'actor_email', type: 'varchar', length: 320, nullable: true })
  actorEmail: string | null;

  @Index()
  @Column({ name: 'actor_ip', type: 'varchar', length: 64, nullable: true })
  actorIp: string | null;

  @Column({ name: 'resource_type', type: 'varchar', length: 64, nullable: true })
  resourceType: string | null;

  @Column({ name: 'resource_id', type: 'varchar', length: 64, nullable: true })
  resourceId: string | null;

  @Column({ name: 'before_json', type: 'jsonb', nullable: true })
  beforeJson: Record<string, unknown> | null;

  @Column({ name: 'after_json', type: 'jsonb', nullable: true })
  afterJson: Record<string, unknown> | null;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'jsonb', nullable: true })
  meta: Record<string, unknown> | null;
}
