import { randomUUID } from 'crypto';
import { Order } from '../../modules/orders/entities/order.entity';
import { RmaRequest } from '../../modules/orders/entities/rma-request.entity';
import { DividendSettlementKit } from './dividend-settlement-kit';
import { OEntry, ORate, OOrder, OResult } from './dividend-oracle';

/** seeding helpers for the dividend oracle specs: raw data in, nothing computed here */
export const centsText = (c: bigint): string => `${c / 100n}.${String(c % 100n).padStart(2, '0')}`;

export type SeedOrder = OOrder & {
  /** discount taken off the items: subtotal = total - shipping + discount, so subtotal and total differ */
  discountCents?: bigint;
};

/** orders (and their refund requests) into the real tables; returns the order ids in input order */
export async function seedOrders(kit: DividendSettlementKit, orders: SeedOrder[]): Promise<string[]> {
  const ids: string[] = [];
  const rows: unknown[] = [];
  const rmas: unknown[] = [];
  for (const o of orders) {
    const id = randomUUID();
    ids.push(id);
    const itemsSubtotal = o.totalCents - o.shipCents + (o.discountCents ?? 0n);
    rows.push({
      regionCode: 'TW',
      id,
      code: `R${id.slice(0, 8)}`,
      buyerId: kit.U(1),
      shopId: kit.U(2),
      status: o.status,
      subtotal: centsText(itemsSubtotal),
      shippingFee: centsText(o.shipCents),
      total: centsText(o.totalCents),
      paymentMethod: 'OFF_PLATFORM',
      shippingAddress: { fullName: 'a' },
      salesEligibleAt: o.eligibleAt ? new Date(o.eligibleAt) : null,
      createdAt: new Date(o.orderedAt ?? o.eligibleAt ?? '2026-08-10T04:00:00.000Z'),
    });
    for (const r of o.refunds) {
      rmas.push({
        orderId: id,
        buyerId: kit.U(1),
        shopId: kit.U(2),
        status: r.status,
        reason: 'r',
        statusChangedAt: new Date(r.changedAt),
        bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'a' },
        refundAmount: centsText(r.cents),
      });
    }
  }
  for (let i = 0; i < rows.length; i += 100) await kit.ds.getRepository(Order).insert(rows.slice(i, i + 100) as never);
  for (let i = 0; i < rmas.length; i += 100) await kit.ds.getRepository(RmaRequest).insert(rmas.slice(i, i + 100) as never);
  return ids;
}

/** rate rows in the given order (= seq); raw SQL with the guard off because the API only takes today-or-later dates */
export async function seedRates(kit: DividendSettlementKit, rates: ORate[]): Promise<void> {
  await kit.ds.query(`ALTER TABLE dividend_rates DISABLE TRIGGER USER`);
  for (const r of rates) {
    await kit.ds.query(`INSERT INTO dividend_rates (rate_bps, effective_date, reason, created_by) VALUES ($1, $2, 'oracle', $3)`, [Number(r.bps), r.effective, kit.U(900)]);
  }
  await kit.ds.query(`ALTER TABLE dividend_rates ENABLE TRIGGER USER`);
}
export async function clearRates(kit: DividendSettlementKit): Promise<void> {
  await kit.ds.query(`ALTER TABLE dividend_rates DISABLE TRIGGER USER`);
  await kit.ds.query(`DELETE FROM dividend_rates`);
  await kit.ds.query(`ALTER TABLE dividend_rates ENABLE TRIGGER USER`);
}

/** slot entries in the given order (= seq); users are the kit's U(n) numbers */
export async function seedEntries(kit: DividendSettlementKit, entries: Array<Omit<OEntry, 'user'> & { n: number }>): Promise<OEntry[]> {
  const out: OEntry[] = [];
  for (const e of entries) {
    await kit.ds.query(
      `INSERT INTO dividend_slot_entries (user_id, quarter, slots, expires_at, kind, reason, created_by) VALUES ($1, $2, $3, $4, 'SET', 'oracle', $5)`,
      [kit.U(e.n), e.quarter, e.slots, e.expiresAt, kit.U(999)],
    );
    out.push({ user: kit.U(e.n), quarter: e.quarter, slots: e.slots, expiresAt: e.expiresAt });
  }
  return out;
}

/** tax switch + rate turned on at `at` (history row = what the lock instant reads); current value on too */
export async function seedTaxOn(kit: DividendSettlementKit, percent: number, at: string): Promise<void> {
  await kit.ds.query(`DELETE FROM system_settings WHERE key IN ('taxEnabled', 'taxRatePercent')`);
  await kit.ds.query(`INSERT INTO system_settings (key, value) VALUES ('taxEnabled', 'true'::jsonb), ('taxRatePercent', $1::jsonb)`, [JSON.stringify(percent)]);
  await kit.ds.query(`ALTER TABLE system_settings_history DISABLE TRIGGER trg_system_settings_history_append_only`);
  await kit.ds.query(
    `INSERT INTO system_settings_history (key, old_value, new_value, reason, at) VALUES ('taxEnabled', 'false'::jsonb, 'true'::jsonb, 'oracle', $1), ('taxRatePercent', '0'::jsonb, $2::jsonb, 'oracle', $1)`,
    [at, JSON.stringify(percent)],
  );
  await kit.ds.query(`ALTER TABLE system_settings_history ENABLE TRIGGER trg_system_settings_history_append_only`);
}

/** a user (ACTIVE unless told otherwise); parent = the account it is a sub-account of (root = that parent, one level) */
export async function mkAccount(kit: DividendSettlementKit, n: number, o: { status?: string; wallet?: boolean; parentN?: number } = {}): Promise<string> {
  const id = kit.U(n);
  await kit.ds.query(
    `INSERT INTO users (id, email, password_hash, roles, status, parent_account_id, root_account_id) VALUES ($1, $2, 'x', 'BUYER', $3, $4, $5) ON CONFLICT DO NOTHING`,
    [id, `u${n}@example.com`, o.status ?? 'ACTIVE', o.parentN ? kit.U(o.parentN) : null, o.parentN ? kit.U(o.parentN) : id],
  );
  if (o.wallet !== false) await kit.ds.query(`INSERT INTO wallets (user_id, available_balance, frozen_balance, currency) VALUES ($1, 0, 0, 'PTS') ON CONFLICT DO NOTHING`, [id]);
  return id;
}

export interface StoredSettlement {
  pool: bigint;
  rem: bigint;
  paid: bigint;
  status: string;
  hash: string;
  items: Map<string, { cents: bigint; points: string; status: string; walletTx: string | null }>;
}
export async function readSettlement(kit: DividendSettlementKit, q: string): Promise<StoredSettlement | null> {
  const [s] = await kit.ds.query(
    `SELECT pool_cents::text AS pool, remainder_cents::text AS rem, paid_total_twd_cents::text AS paid, status, report_hash FROM dividend_settlements WHERE quarter = $1`,
    [q],
  );
  if (!s) return null;
  const rows: Array<{ user_id: string; cents: string; points: string; status: string; wallet_tx_id: string | null }> = await kit.ds.query(
    `SELECT user_id, amount_twd_cents::text AS cents, points::text AS points, status, wallet_tx_id FROM dividend_settlement_items WHERE quarter = $1 ORDER BY user_id`,
    [q],
  );
  return {
    pool: BigInt(s.pool),
    rem: BigInt(s.rem),
    paid: BigInt(s.paid),
    status: s.status,
    hash: s.report_hash,
    items: new Map(rows.map((r) => [r.user_id, { cents: BigInt(r.cents), points: r.points, status: r.status, walletTx: r.wallet_tx_id }])),
  };
}

/** the oracle amounts against the stored snapshot; returns the first difference as text, '' when identical */
export function diffSnapshot(want: OResult, got: StoredSettlement): string {
  if (got.pool !== want.poolCents) return `pool ${got.pool} <> oracle ${want.poolCents}`;
  if (got.rem !== want.remainderCents) return `remainder ${got.rem} <> oracle ${want.remainderCents}`;
  if (got.items.size !== want.shareNtd.size) return `items ${got.items.size} <> holders ${want.shareNtd.size}`;
  for (const [u, ntd] of want.shareNtd) {
    const it = got.items.get(u);
    if (!it) return `no item for ${u}`;
    if (it.cents !== ntd * 100n) return `item ${u}: ${it.cents} <> oracle ${ntd * 100n}`;
  }
  let sum = got.rem;
  for (const it of got.items.values()) sum += it.cents;
  if (sum !== got.pool) return `sum(items)+remainder ${sum} <> pool ${got.pool}`;
  return '';
}
