import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DividendReportService } from './dividend-report.service';
import { currentQuarter } from './dividend-quarter';
import { DividendSlotsService } from './dividend-slots.service';

/**
 * The signed-in owner's view of the dividend: HIS slots at the end of a quarter and what they are worth. The account comes from the
 * token; nothing about another account, the pool or the total number of slots is returned.
 *
 *  - currentNtd          share with the orders that are ALREADY eligible (what the report of the quarter shows today)
 *  - withProvisionalNtd  share if the delivered orders still inside the return window all qualify as well (an upper estimate;
 *                        null once the quarter is locked: nothing moves any more)
 *  - settlement          the credited line, once the quarter was settled
 * It is an ESTIMATE until the quarter is locked: admin can still change slots, and orders can still be returned.
 */
@Injectable()
export class DividendMyEstimateService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly report: DividendReportService,
    private readonly slots: DividendSlotsService,
  ) {}

  async mine(userId: string, quarterIn?: string) {
    const now = this.report.now();
    const quarter = quarterIn ?? currentQuarter(now);
    const rep = await this.report.report(quarter); // validates the quarter shape
    const holdings = await this.slots.holdings(quarter);
    const own = holdings.items.find((h) => h.userId === userId);
    const slots = own?.slots ?? 0;
    const expiresAt = own?.expiresAt ?? null;

    const share = rep.byAccount.find((a) => a.userId === userId);
    const currentNtd = share?.shareNtd ?? 0;
    // the same arithmetic as calculateDividend: floor(pool_cents x slots / (total slots x 100))
    const total = rep.totals.totalSlots;
    const withProvisionalNtd =
      rep.locked || slots <= 0 || total <= 0
        ? rep.locked
          ? null
          : 0
        : Number((BigInt(rep.provisional.poolWithProvisionalCents) * BigInt(slots)) / (BigInt(total) * 100n));

    const [item]: Array<{ amount_twd_cents: string; points: string; status: string; credited_at: Date | null }> = await this.dataSource.query(
      `SELECT amount_twd_cents::text AS amount_twd_cents, points::text AS points, status, credited_at
         FROM dividend_settlement_items WHERE user_id = $1 AND quarter = $2`,
      [userId, quarter],
    );

    return {
      quarter,
      currentQuarter: rep.currentQuarter,
      closed: rep.closed,
      locked: rep.locked,
      lockAt: rep.lockAt,
      slots,
      expiresAt,
      /** slots are 0 at the end of this quarter only because they expire before it */
      expiredBeforeQuarterEnd: slots === 0 && expiresAt !== null,
      estimate: { currentNtd, withProvisionalNtd },
      settlement: item
        ? { status: item.status, amountTwdCents: Number(item.amount_twd_cents), points: item.points, creditedAt: item.credited_at ? new Date(item.credited_at).toISOString() : null }
        : null,
    };
  }
}
