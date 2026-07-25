import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'mlm_rank_configs' })
export class MlmRankConfig {
  @PrimaryColumn({ type: 'smallint' })
  rank: number;

  @Column({ type: 'varchar', length: 64 })
  name: string;

  @Column({ name: 'team_percent', type: 'numeric', precision: 8, scale: 4 })
  teamPercent: string;

  @Column({
    name: 'referral_percent',
    type: 'numeric',
    precision: 8,
    scale: 4,
  })
  referralPercent: string;

  /** Threshold marker: 5 / 6 / 7 / 10, or null if not in a global fund tier. */
  @Column({ name: 'global_fund_tier', type: 'smallint', nullable: true })
  globalFundTier: number | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;
}
