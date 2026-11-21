import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { UserStatus } from '../../../common/constants/user-status';

@Entity({ name: 'quarterly_rank_snapshots' })
@Index(['periodKey', 'userId'], { unique: true })
export class QuarterlyRankSnapshot {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index()
  @Column({ name: 'period_key', type: 'varchar', length: 7 })
  periodKey: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'mlm_rank', type: 'smallint' })
  mlmRank: number;

  @Column({ name: 'account_status', type: 'varchar', length: 20 })
  accountStatus: UserStatus;

  /** C3a: the user's chosen region when the snapshot was taken (written only, not used to split funds yet). */
  @Column({ name: 'region_code', type: 'varchar', length: 8, default: 'TW' })
  regionCode: string;

  /** Cutoff instant stamped on capture (last ms of the quarter, GMT+8). */
  @Column({ name: 'captured_at', type: 'timestamptz' })
  capturedAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
