import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import {
  WalletWithdrawBelowMinException,
  WalletWithdrawMonthlyLimitException,
  WalletWithdrawNotMultipleException,
  WalletWithdrawTooSoonException,
} from '../../common/errors/domain.exceptions';
import { WALLET_STEP_POINTS } from '../../common/constants/wallet.constants';
import { RegionsService } from '../regions/regions.service';
import { SettingsService } from '../settings/settings.service';

export interface WithdrawRules {
  step: number;
  minPoints: number;
  maxPerMonth: number;
  minGapDays: number;
  /** Requests of the current calendar month, failed transfers left out. */
  usedThisMonth: number;
  /** YYYY-MM-DD in the account's region; null when a request is allowed today. */
  nextAllowedDate: string | null;
  blockedBy: 'MONTH' | 'GAP' | null;
}

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/**
 * MQ-05: who may withdraw how much, and how often. Amounts are multiples of 1000 and at least the admin minimum.
 * At most N requests per calendar month, each at least X calendar days after the previous one. Rejected requests count;
 * a request whose bank transfer failed (PAY_FAILED) does not (MQ-14). Months and days are those of the account's region.
 */
@Injectable()
export class WithdrawPolicy {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly settings: SettingsService,
    private readonly regions: RegionsService,
  ) {}

  async rules(userId: string, now = new Date(), manager: EntityManager = this.dataSource.manager): Promise<WithdrawRules> {
    const minPoints = await this.settings.get<number>('withdrawMinPoints');
    const maxPerMonth = await this.settings.get<number>('withdrawMaxPerMonth');
    const minGapDays = await this.settings.get<number>('withdrawMinGapDays');

    const [user] = await manager.query(`SELECT region_code FROM users WHERE id = $1`, [userId]);
    const clock = await this.regions.clockFor(user?.region_code ?? 'TW');
    const month = clock.yearMonthOf(now);
    const { start, end } = clock.monthRange(month);
    const [row]: Array<{ used: number; last: Date | null }> = await manager.query(
      `SELECT count(*) FILTER (WHERE created_at >= $2 AND created_at < $3)::int AS used, max(created_at) AS last
         FROM payout_requests WHERE user_id = $1 AND status <> 'PAY_FAILED'`,
      [userId, start, end],
    );

    const today = clock.dateString(now);
    const gapDate = row.last ? addDays(clock.dateString(new Date(row.last)), minGapDays) : today;
    const monthDate = row.used >= maxPerMonth ? clock.dateString(end) : today;
    const next = gapDate > monthDate ? gapDate : monthDate;
    return {
      step: WALLET_STEP_POINTS,
      minPoints,
      maxPerMonth,
      minGapDays,
      usedThisMonth: row.used,
      nextAllowedDate: next > today ? next : null,
      blockedBy: monthDate > today ? 'MONTH' : gapDate > today ? 'GAP' : null,
    };
  }

  /** Refuses a wrong amount or a request that comes too early. `amountCents` is positive. */
  async assertAllowed(userId: string, amountCents: bigint, now = new Date()): Promise<void> {
    if (amountCents % BigInt(WALLET_STEP_POINTS * 100) !== 0n) {
      throw new WalletWithdrawNotMultipleException();
    }
    const rules = await this.rules(userId, now);
    if (amountCents < BigInt(rules.minPoints) * 100n) {
      throw new WalletWithdrawBelowMinException(rules.minPoints);
    }
    this.assertFrequency(rules);
  }

  /** The binding check, inside the transaction that inserts the request: one request of an account at a time. */
  async lockAndAssertFrequency(userId: string, manager: EntityManager, now = new Date()): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtext('wallet-withdraw:' || $1))`, [userId]);
    this.assertFrequency(await this.rules(userId, now, manager));
  }

  private assertFrequency(rules: WithdrawRules): void {
    if (rules.blockedBy === 'MONTH') {
      throw new WalletWithdrawMonthlyLimitException(rules.maxPerMonth, rules.nextAllowedDate as string);
    }
    if (rules.blockedBy === 'GAP') {
      throw new WalletWithdrawTooSoonException(rules.minGapDays, rules.nextAllowedDate as string);
    }
  }
}
