import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DividendReportService } from './dividend-report.service';
import { currentQuarter } from './dividend-quarter';
import { DividendSlotsService, loadEntryLites } from './dividend-slots.service';
import { holdingsAt } from './dividend-slots';

/**
 * The signed-in owner's view of the dividend: HIS slots at the end of a quarter and what they are worth. The account comes from the
 * token; nothing about the pool, the total number of slots or another account is returned, except the slot counts of
 * the owner's OWN sub-accounts (MQ-10, the sub-account tree, not the referral tree).
 *
 *  - active / subAccounts  the slots valid right now (not expired), whatever quarter is being looked at
 *  - currentNtd          share with the orders that are ALREADY eligible (what the report of the quarter shows today).
 *    What the orders still inside the return window would add is NOT returned to the owner (client sheet "Logic đã chốt" STT 11)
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
    const [item]: Array<{ amount_twd_cents: string; points: string; status: string; credited_at: Date | null }> = await this.dataSource.query(
      `SELECT amount_twd_cents::text AS amount_twd_cents, points::text AS points, status, credited_at
         FROM dividend_settlement_items WHERE user_id = $1 AND quarter = $2`,
      [userId, quarter],
    );

    // MQ-10: the slots valid right now, the owner's and those of every account under him in the sub-account tree
    const thisQuarter = currentQuarter(now);
    const latest = holdingsAt(await loadEntryLites(this.dataSource, thisQuarter), thisQuarter);
    const activeOf = (id: string) => {
      const h = latest.get(id);
      const expiry = h?.expiresAt ?? null;
      // holdingsAt() judges expiry at the END of the quarter; here the question is "valid today"
      const valid = h !== undefined && (expiry === null || expiry.getTime() > now.getTime());
      const count = valid ? h.rawSlots : 0;
      return { slots: count, expiresAt: count > 0 && expiry ? expiry.toISOString() : null };
    };
    const children: Array<{ id: string; full_name: string | null; email: string }> = await this.dataSource.query(
      `WITH RECURSIVE tree AS (
         SELECT id, full_name, email, status, created_at FROM users WHERE parent_account_id = $1
         UNION
         SELECT u.id, u.full_name, u.email, u.status, u.created_at FROM users u JOIN tree t ON u.parent_account_id = t.id
       )
       SELECT id, full_name, email FROM tree WHERE status <> 'DELETED' ORDER BY created_at, id`,
      [userId],
    );
    const subItems = children.map((c) => ({ userId: c.id, fullName: c.full_name, email: c.email, ...activeOf(c.id) }));

    return {
      active: activeOf(userId),
      subAccounts: { items: subItems, slots: subItems.reduce((a, c) => a + c.slots, 0) },
      quarter,
      currentQuarter: rep.currentQuarter,
      closed: rep.closed,
      locked: rep.locked,
      lockAt: rep.lockAt,
      slots,
      expiresAt,
      /** slots are 0 at the end of this quarter only because they expire before it */
      expiredBeforeQuarterEnd: slots === 0 && expiresAt !== null,
      estimate: { currentNtd },
      settlement: item
        ? { status: item.status, amountTwdCents: Number(item.amount_twd_cents), points: item.points, creditedAt: item.credited_at ? new Date(item.credited_at).toISOString() : null }
        : null,
    };
  }
}
