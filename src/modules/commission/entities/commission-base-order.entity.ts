import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

/**
 * C1-1: one row per order counted by one run of the monthly TEAM / quarterly GLOBAL base read (run_id
 * is stored in meta.baseRunId of every ledger row of that run). Bookkeeping only.
 */
@Entity({ name: 'commission_base_orders' })
export class CommissionBaseOrder {
  @PrimaryColumn({ name: 'run_id', type: 'uuid' })
  runId: string;

  @Index()
  @PrimaryColumn({ name: 'order_id', type: 'uuid' })
  orderId: string;

  @Column({ name: 'period_kind', type: 'varchar', length: 8 })
  periodKind: 'MONTH' | 'QUARTER';

  @Column({ name: 'period_key', type: 'varchar', length: 8 })
  periodKey: string;

  @Column({ name: 'subtotal_cents', type: 'bigint' })
  subtotalCents: string;

  @Column({ name: 'taken_at', type: 'timestamptz', default: () => 'now()' })
  takenAt: Date;
}
