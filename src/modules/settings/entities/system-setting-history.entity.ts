import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

/**
 * Append-only change log of system_settings. Rows are only ever inserted (a DB
 * trigger rejects UPDATE and DELETE), so the history of a parameter such as
 * the dividend edit window cannot be rewritten.
 */
@Entity({ name: 'system_settings_history' })
@Index('idx_system_settings_history_key_at', ['key', 'at'])
export class SystemSettingHistory {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 64 })
  key: string;

  @Column({ name: 'old_value', type: 'jsonb', nullable: true })
  oldValue: unknown;

  @Column({ name: 'new_value', type: 'jsonb', nullable: true })
  newValue: unknown;

  @Column({ name: 'changed_by', type: 'uuid', nullable: true })
  changedBy: string | null;

  @Column({ type: 'text' })
  reason: string;

  @CreateDateColumn({ name: 'at', type: 'timestamptz' })
  at: Date;
}
