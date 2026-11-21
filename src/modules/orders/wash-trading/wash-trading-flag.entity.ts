import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export const WASH_TRADING_RULES = ['REFERRAL_CHAIN_LINK', 'SHARED_BANK_ACCOUNT', 'SUB_ACCOUNT_REFERRAL'] as const;
export type WashTradingRule = (typeof WASH_TRADING_RULES)[number];

/**
 * N3: technical wash-trading signal on a sales-eligible order. A flag blocks
 * nothing and changes nobody's payout; it only gives staff something to
 * review. details never contain bank numbers (user ids / roles only).
 */
@Entity({ name: 'wash_trading_flags' })
@Index('uq_wash_trading_flags_order_rule', ['orderId', 'rule'], { unique: true })
@Index('idx_wash_trading_flags_created', ['createdAt'])
export class WashTradingFlag {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'buyer_id', type: 'uuid' })
  buyerId: string;

  @Column({ name: 'shop_id', type: 'uuid' })
  shopId: string;

  @Column({ name: 'seller_id', type: 'uuid' })
  sellerId: string;

  @Column({ type: 'varchar', length: 40 })
  rule: WashTradingRule;

  @Column({ type: 'jsonb', default: () => `'{}'` })
  details: Record<string, unknown>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
