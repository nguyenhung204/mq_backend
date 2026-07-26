import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  CommissionType,
  GLOBAL_FUND_PERCENT,
  LOYALTY_BONUS_USD,
  LOYALTY_MONTHLY_THRESHOLD_USD,
  LOYALTY_MONTHS_REQUIRED,
} from '../../common/constants/commission.constants';
import { OrderStatus } from '../../common/constants/order-status';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MlmClosure } from '../mlm/entities/mlm-closure.entity';
import { Order } from '../orders/entities/order.entity';
import { User } from '../users/entities/user.entity';
import { UsersService } from '../users/users.service';
import { WalletNotifyService } from '../wallet/wallet-notify.service';
import { CommissionLedgerService } from './commission-ledger.service';
import { calcDifferential } from './differential.engine';
import { MonthlyVolumeSnapshot } from './entities/monthly-volume-snapshot.entity';

function previousYearMonth(d = new Date()): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const y = x.getUTCFullYear();
  const m = String(x.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function monthRangeUtc(yearMonth: string): { start: Date; end: Date } {
  const [y, m] = yearMonth.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
  const end = new Date(Date.UTC(y, m, 1, 0, 0, 0));
  return { start, end };
}

@Injectable()
export class MonthlyCommissionJob {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectRepository(MlmClosure)
    private readonly closure: Repository<MlmClosure>,
    @InjectRepository(MonthlyVolumeSnapshot)
    private readonly snapshots: Repository<MonthlyVolumeSnapshot>,
    private readonly usersService: UsersService,
    private readonly commissions: CommissionLedgerService,
    private readonly audit: AuditLogger,
    private readonly notify: WalletNotifyService,
  ) {}

  /** 02:00 UTC on the 1st — process previous calendar month. */
  @Cron('0 2 1 * *')
  async runScheduled(): Promise<void> {
    const ym = previousYearMonth();
    await this.runForMonth(ym);
  }

  async runForMonth(yearMonth: string): Promise<void> {
    this.audit.info({
      action: 'commission.monthly.start',
      outcome: 'success',
      resourceType: 'period',
      resourceId: yearMonth,
    });
    try {
      await this.computeSnapshots(yearMonth);
      await this.payTeamBonuses(yearMonth);
      await this.payLoyalty(yearMonth);
      await this.payGlobalFunds(yearMonth);
      this.audit.info({
        action: 'commission.monthly.complete',
        outcome: 'success',
        resourceType: 'period',
        resourceId: yearMonth,
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      this.audit.error({
        action: 'commission.monthly',
        outcome: 'failure',
        resourceType: 'period',
        resourceId: yearMonth,
        reason,
      });
      await this.notify.toPayoutStaff(
        'Monthly commission job failed',
        `Period ${yearMonth}: ${reason}`,
      );
      throw err;
    }
  }

  async computeSnapshots(yearMonth: string): Promise<void> {
    const { start, end } = monthRangeUtc(yearMonth);
    const delivered = await this.orders
      .createQueryBuilder('o')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .getMany();

    const personal = new Map<string, number>();
    for (const o of delivered) {
      personal.set(
        o.buyerId,
        (personal.get(o.buyerId) ?? 0) + Number(o.subtotal),
      );
    }

    const allUsers = await this.users.find();
    const now = new Date();
    for (const u of allUsers) {
      const personalPv = personal.get(u.id) ?? 0;
      const downline = await this.closure.find({
        where: { ancestorId: u.id },
      });
      let downlinePv = 0;
      for (const row of downline) {
        if (row.depth <= 0) continue;
        downlinePv += personal.get(row.descendantId) ?? 0;
      }
      await this.snapshots.save(
        this.snapshots.create({
          userId: u.id,
          yearMonth,
          personalPv: personalPv.toFixed(2),
          downlinePv: downlinePv.toFixed(2),
          computedAt: now,
        }),
      );
    }
  }

  /**
   * For each user with downline PV, walk each F1 branch: volume of that F1's
   * personal+downline in month, then differential along path F1→…→user.
   * Simplified MVP: treat entire downline_pv as one volume under max F1 rate
   * path — actually compute per direct F1 branch.
   */
  async payTeamBonuses(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    const snapByUser = new Map(snaps.map((s) => [s.userId, s]));
    const users = await this.users.find();
    const byId = new Map(users.map((u) => [u.id, u]));

    for (const user of users) {
      const f1s = await this.closure.find({
        where: { ancestorId: user.id, depth: 1 },
      });
      for (const f1 of f1s) {
        const f1User = byId.get(f1.descendantId);
        if (!f1User) continue;
        const branchVolume =
          Number(snapByUser.get(f1.descendantId)?.personalPv ?? 0) +
          Number(snapByUser.get(f1.descendantId)?.downlinePv ?? 0);
        if (branchVolume <= 0) continue;

        // Chain from F1 up to current user (inclusive of F1 as volume source)
        const chain: User[] = [];
        let cur: User | undefined = f1User;
        const guard = new Set<string>();
        while (cur && !guard.has(cur.id)) {
          guard.add(cur.id);
          chain.push(cur);
          if (cur.id === user.id) break;
          cur = cur.referrerId ? byId.get(cur.referrerId) : undefined;
        }
        if (!chain.length || chain[chain.length - 1]?.id !== user.id) continue;

        const ranks = chain.map((c) => c.mlmRank);
        const results = calcDifferential(ranks, branchVolume, {
          includeSelf: false,
        });
        for (const r of results) {
          if (r.pay <= 0) continue;
          const beneficiary = chain[r.index];
          await this.commissions.creditIdempotent({
            type: CommissionType.TEAM,
            beneficiaryUserId: beneficiary.id,
            beneficiaryRank: beneficiary.mlmRank,
            payoutAmount: r.pay,
            baseAmount: branchVolume,
            ratePercent: r.differential * 100,
            idempotencyKey: `TEAM:${yearMonth}:${beneficiary.id}:${f1.descendantId}`,
            branchRootUserId: f1.descendantId,
            periodYearMonth: yearMonth,
            meta: { differential: r.differential, chainRanks: ranks },
          });
        }
      }
    }
  }

  async payLoyalty(yearMonth: string): Promise<void> {
    const snaps = await this.snapshots.find({ where: { yearMonth } });
    for (const snap of snaps) {
      const user = await this.usersService.findById(snap.userId);
      if (!user) continue;
      const personal = Number(snap.personalPv);
      let next = user.consecutiveQualifyingMonths;
      if (personal >= LOYALTY_MONTHLY_THRESHOLD_USD) {
        next += 1;
      } else {
        next = 0;
      }

      if (next >= LOYALTY_MONTHS_REQUIRED) {
        await this.commissions.creditIdempotent({
          type: CommissionType.LOYALTY,
          beneficiaryUserId: user.id,
          beneficiaryRank: user.mlmRank,
          payoutAmount: LOYALTY_BONUS_USD,
          baseAmount: personal,
          ratePercent: 0,
          idempotencyKey: `LOYALTY:${yearMonth}:${user.id}`,
          periodYearMonth: yearMonth,
          meta: { consecutiveMonths: next },
        });
        next = 0;
      }
      await this.usersService.updateConsecutiveQualifyingMonths(user.id, next);
    }
  }

  async payGlobalFunds(yearMonth: string): Promise<void> {
    const { start, end } = monthRangeUtc(yearMonth);
    const row = await this.orders
      .createQueryBuilder('o')
      .select('COALESCE(SUM(o.subtotal),0)', 'gmv')
      .where('o.status = :status', { status: OrderStatus.DELIVERED })
      .andWhere('o.delivered_at >= :start', { start })
      .andWhere('o.delivered_at < :end', { end })
      .getRawOne<{ gmv: string }>();
    const gmv = Number(row?.gmv ?? 0);
    if (gmv <= 0) return;

    const fundAmount = Number((gmv * GLOBAL_FUND_PERCENT).toFixed(2));
    const tiers = [5, 6, 7, 10] as const;
    const users = await this.users.find();

    for (const tier of tiers) {
      const eligible = users.filter((u) => u.mlmRank >= tier);
      if (eligible.length === 0) {
        // Company keeps — no credit
        continue;
      }
      const share = Number((fundAmount / eligible.length).toFixed(2));
      if (share <= 0) continue;
      for (const u of eligible) {
        await this.commissions.creditIdempotent({
          type: CommissionType.GLOBAL,
          beneficiaryUserId: u.id,
          beneficiaryRank: u.mlmRank,
          payoutAmount: share,
          baseAmount: fundAmount,
          ratePercent: GLOBAL_FUND_PERCENT * 100,
          idempotencyKey: `GLOBAL:${yearMonth}:${tier}:${u.id}`,
          periodYearMonth: yearMonth,
          meta: { tier, gmv, fundAmount, eligible: eligible.length },
        });
      }
    }
  }
}
