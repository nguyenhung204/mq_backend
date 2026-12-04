import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { RefundCases1724800000000 } from '../../database/migrations/1724800000000-RefundCases';
import { CommissionLedgerService } from '../commission/commission-ledger.service';
import { CommissionBaseOrder } from '../commission/entities/commission-base-order.entity';
import { CommissionLedger } from '../commission/entities/commission-ledger.entity';
import { Order } from '../orders/entities/order.entity';
import { OrderStatusHistory } from '../orders/entities/order-status-history.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { User } from '../users/entities/user.entity';
import { WalletTransaction } from '../wallet/entities/wallet-transaction.entity';
import { Wallet } from '../wallet/entities/wallet.entity';
import { WalletLedgerService } from '../wallet/wallet-ledger.service';
import { AccountingExportService } from './accounting-export.service';
import { InMemoryExportLimiter } from './export-limiter';

function prng(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const cents = (s: string): bigint => {
  const [w, f = ''] = s.replace('-', '').split('.'); // MQ-07: whole values are written without ".00"
  const c = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0'));
  return s.startsWith('-') ? -c : c;
};

/** Review round 2: M1 (TWD ties for held / refunded / credited / refunded rows), L3 (credit instant), perf index. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)(
  'commission export, real C1 flow (round 2)',
  () => {
    jest.setTimeout(240000);
    let ds: DataSource;
    let ledger: CommissionLedgerService;
    let exp: AccountingExportService;
    const audit = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
    const prevHold = process.env.COMMISSION_PAYOUT_HOLD;

    beforeAll(async () => {
      ds = await openScratchDb('t_acct_c1', {
        entities: [
          CommissionBaseOrder,
          CommissionLedger,
          Order,
          OrderStatusHistory,
          RmaRequest,
          Wallet,
          WalletTransaction,
          User,
        ],
        synchronize: true,
      });
      const qr = ds.createQueryRunner();
      await new RefundCases1724800000000().up(qr);
      await qr.release();
      ledger = new CommissionLedgerService(
        ds.getRepository(CommissionLedger),
        new WalletLedgerService(
          ds.getRepository(Wallet),
          ds.getRepository(WalletTransaction),
        ),
        { toUser: jest.fn(), toPayoutStaff: jest.fn() } as never,
        audit as never,
        {
          getLatestRates: async () => ({ rates: { TWD: 1, USD: 0.031 } }),
        } as never,
        { getPointUsdValue: async () => 0.99999 } as never,
      );
      exp = new AccountingExportService(
        ds,
        audit as never,
        { get: async () => null } as never,
        new InMemoryExportLimiter(),
      );
    });
    afterAll(async () => {
      if (prevHold === undefined) delete process.env.COMMISSION_PAYOUT_HOLD;
      else process.env.COMMISSION_PAYOUT_HOLD = prevHold;
      await dropScratchDb(ds, 't_acct_c1');
    });
    beforeEach(async () => {
      jest.clearAllMocks();
      await ds.query(
        'TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE',
      );
    });

    const mkOrder = async (total: string) => {
      const id = randomUUID();
      await ds.getRepository(Order).insert({
        regionCode: 'TW',
        id,
        code: `O${id.slice(0, 8)}`,
        buyerId: randomUUID(),
        shopId: randomUUID(),
        status: 'DELIVERED',
        subtotal: total,
        shippingFee: '0.00',
        total,
        paymentMethod: 'BANK_TRANSFER',
        shippingAddress: { fullName: 'x', phone: '1', line1: 'a', city: 'c' },
      } as never);
      return id;
    };
    const refund = async (orderId: string, amount: string) =>
      ds.getRepository(RmaRequest).insert({
        id: randomUUID(),
        orderId,
        buyerId: randomUUID(),
        shopId: randomUUID(),
        status: 'COMPLETED',
        reason: 'r',
        bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' },
        refundAmount: amount,
      } as never);
    async function exportRows() {
      const plan = exp.commissionLedgerPlan(
        { from: new Date('2000-01-01'), to: new Date('2100-01-01') },
        {},
      );
      const { chunks } = await exp.open(plan, { id: 'acc' } as never);
      let text = '';
      for await (const c of chunks) text += c;
      // plain parse: the fixtures contain no quotes or commas
      const lines = text
        .slice(1)
        .trimEnd()
        .split('\r\n')
        .map((l) => l.split(','));
      const h = lines[0];
      return {
        h,
        data: lines.slice(1).filter((r) => !r[0].startsWith('TOTAL')),
      };
    }

    it('property: held, partly refunded, credited, refunded again, fully refunded: per ledger row the wallet_twd of its credit + reversals equals what is left, and wallet_points equal the wallet balance', async () => {
      for (const seed of [1, 2, 3, 4]) {
        const rnd = prng(seed * 7919);
        await ds.query(
          'TRUNCATE commission_base_orders, commission_ledger, orders, order_status_history, rma_requests, wallets, wallet_transactions CASCADE',
        );
        const user = randomUUID();
        const orders: string[] = [];
        for (let i = 0; i < 6; i += 1) {
          const o = await mkOrder('1000.00');
          orders.push(o);
          process.env.COMMISSION_PAYOUT_HOLD = 'true';
          await ledger.creditIdempotent({
            type: 'REFERRAL' as never,
            beneficiaryUserId: user,
            beneficiaryRank: 3,
            payoutAmount: 100 + Math.floor(rnd() * 50),
            baseAmount: 1000,
            ratePercent: 10,
            idempotencyKey: `R:${o}`,
            sourceOrderId: o,
          });
          let refunded = 0;
          const part = async (pct: number) => {
            const amt = Math.floor(1000 * pct);
            if (refunded + amt >= 1000) return;
            refunded += amt;
            await refund(o, `${amt}.00`);
            await ledger.reconcileRefundForOrder(o);
          };
          if (rnd() < 0.7) await part(0.1 + rnd() * 0.4); // while held
          const flush = rnd() < 0.85;
          if (flush) {
            process.env.COMMISSION_PAYOUT_HOLD = 'false';
            await ledger.flushPendingCredits();
            process.env.COMMISSION_PAYOUT_HOLD = 'true';
          }
          if (rnd() < 0.5) await part(0.05 + rnd() * 0.2); // after credit
          if (rnd() < 0.6) {
            await refund(o, `${1000 - refunded}.00`); // the rest: full refund
            await ledger.reconcileRefundForOrder(o);
          }
        }
        const { h, data } = await exportRows();
        const col = (r: string[], n: string) => r[h.indexOf(n)];
        const originals = await ds.query(
          `SELECT id, status, payout_amount::text AS p FROM commission_ledger WHERE meta->>'reversal' IS DISTINCT FROM 'true'`,
        );
        for (const o of originals) {
          const mine = data.filter(
            (r) =>
              col(r, 'movement_id') === o.id ||
              col(r, 'original_ledger_id') === o.id,
          );
          const sum = mine.reduce(
            (a, r) => a + cents(col(r, 'wallet_twd')),
            0n,
          );
          const credited = mine.some((r) => col(r, 'movement') === 'CREDIT');
          const expected = !credited
            ? 0n
            : o.status === 'VOID'
              ? 0n
              : cents(o.p);
          expect({ seed, row: o.id, sum }).toEqual({
            seed,
            row: o.id,
            sum: expected,
          });
        }
        const pts = data.reduce(
          (a, r) => a + cents(col(r, 'wallet_points')),
          0n,
        );
        const bal = await ds.query(
          `SELECT COALESCE(SUM(available_balance),0)::numeric(14,2)::text AS s FROM wallets WHERE user_id = $1`,
          [user],
        );
        expect(pts).toBe(cents(bal[0].s));
      }
    });

    it('L3: credited_at is the instant of the wallet transaction (same DB clock): both exports date a credit alike', async () => {
      process.env.COMMISSION_PAYOUT_HOLD = 'false';
      const o = await mkOrder('500.00');
      const user = randomUUID();
      await ledger.creditIdempotent({
        type: 'REFERRAL' as never,
        beneficiaryUserId: user,
        beneficiaryRank: 3,
        payoutAmount: 50,
        baseAmount: 500,
        ratePercent: 10,
        idempotencyKey: `L3:${o}`,
        sourceOrderId: o,
      });
      const r = (
        await ds.query(
          `SELECT cl.credited_at, wt.created_at FROM commission_ledger cl JOIN wallet_transactions wt ON wt.id = cl.wallet_tx_id`,
        )
      )[0];
      expect(new Date(r.credited_at).getTime()).toBe(
        new Date(r.created_at).getTime(),
      );
    });

    it('perf: a one-day range over 120k ledger rows uses the movement-instant index, not a sequential scan', async () => {
      await ds.query(
        `INSERT INTO commission_ledger (type, beneficiary_user_id, beneficiary_rank, base_amount, rate_percent, payout_amount, status, idempotency_key, meta, created_at, credited_at, wallet_tx_id)
       SELECT 'REFERRAL', gen_random_uuid(), 1, 1, 1, 1, CASE WHEN g % 3 = 0 THEN 'PENDING' ELSE 'CREDITED' END, 'P' || g, '{"points":1}'::jsonb,
              timestamptz '2025-01-01' + g * interval '8 minutes',
              CASE WHEN g % 3 = 0 THEN NULL ELSE timestamptz '2025-01-01' + g * interval '8 minutes' + interval '2 hours' END,
              CASE WHEN g % 3 = 0 THEN NULL ELSE gen_random_uuid() END
       FROM generate_series(1, 120000) g`,
      );
      await ds.query('ANALYZE commission_ledger');
      const plan = exp.commissionLedgerPlan(
        {
          from: new Date('2025-06-01T00:00:00Z'),
          to: new Date('2025-06-02T00:00:00Z'),
        },
        {},
      );
      let explained = '';
      await plan.count(async (sql, params) => {
        const rows = await ds.query(`EXPLAIN ${sql}`, params);
        explained = rows
          .map((r: Record<string, string>) => r['QUERY PLAN'])
          .join('\n');
        return [{ n: 0 }];
      });
      const def = (
        await ds.query(
          `SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_commission_ledger_movement_at' AND schemaname = current_schema()`,
        )
      )[0].indexdef as string;
      expect(def).toMatch(/credited_at/); // the index is on the movement instant, not on created_at alone
      expect(explained).toMatch(/idx_commission_ledger_movement_at/);
      expect(explained).not.toMatch(/Seq Scan on commission_ledger cl/);
    });
  },
);
