import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  OneToMany,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { NotificationType } from '../../../common/constants/notification-type';
import type { NotificationTarget } from './notification-target.entity';
import type { NotificationUser } from './notification-user.entity';

@Entity({ name: 'notifications' })
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({
    type: 'varchar',
    length: 64,
    default: NotificationType.GENERIC,
  })
  type: NotificationType;

  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text' })
  body: string;

  /** Deep-link payload for FE (ids only). */
  @Column({ type: 'simple-json', nullable: true })
  meta: Record<string, string> | null;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  /** Snapshot of estimated recipients at send time (admin history). */
  @Column({ name: 'recipient_count', type: 'int', nullable: true })
  recipientCount: number | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @OneToMany('NotificationTarget', 'notification', { cascade: true })
  targets: NotificationTarget[];

  @OneToMany('NotificationUser', 'notification')
  receipts: NotificationUser[];
}
