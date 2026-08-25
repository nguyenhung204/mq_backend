import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { NotificationTargetType } from '../../../common/constants/notification-type';
import { Notification } from './notification.entity';

@Entity({ name: 'notification_targets' })
@Index(['targetType', 'targetValue'])
@Index(['shopId'])
export class NotificationTarget {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'notification_id', type: 'uuid' })
  notificationId: string;

  @Column({ name: 'target_type', type: 'varchar', length: 16 })
  targetType: NotificationTargetType;

  /** userId or UserRole; null when targetType is ALL. */
  @Column({ name: 'target_value', type: 'varchar', length: 64, nullable: true })
  targetValue: string | null;

  /** Only for SHOP_ROLE. */
  @Column({ name: 'shop_id', type: 'uuid', nullable: true })
  shopId: string | null;

  @ManyToOne(() => Notification, (n) => n.targets, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'notification_id' })
  notification: Notification;
}
