import { DataSource } from 'typeorm';

/**
 * Area D (refund / RMA / clawback / accounting CSV) test helpers. INDEPENDENT of production: nothing here imports a
 * production calculation. Money is BigInt cents, points are BigInt hundredths.
 */

/** '12.34' / 12.34 -> 1234n (strings are parsed digit by digit, never through a float). */
export const c100 = (v: string | number): bigint => {
  const s = typeof v === 'number' ? v.toFixed(2) : v.trim();
  const neg = s.startsWith('-');
  const [w, f = ''] = (neg ? s.slice(1) : s).split('.');
  const out = BigInt(w || '0') * 100n + BigInt(f.padEnd(2, '0').slice(0, 2));
  return neg ? -out : out;
};

export const m100 = (c: bigint): string => {
  const neg = c < 0n;
  const a = neg ? -c : c;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
};

/** SPEC (TEST-GUIDE C1-b, flows-audit C1-1): cumulative clawback of one order from one row = floor(P x share x R_cum / T),
 * truncated to whole units (MQ-03); a full refund of a row that serves only this order takes everything. P and the result are in 1/100. */
export const clawCum = (p: bigint, shareNum: bigint, shareDen: bigint, rCum: bigint, total: bigint): bigint => {
  const r = rCum > total ? total : rCum;
  if (r >= total && shareNum >= shareDen) return p;
  const raw = ((p * shareNum * r) / (shareDen * total * 100n)) * 100n;
  return raw > p ? p : raw;
};

/** mulberry32: a fixed seed gives the same sequence on every run. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** RFC 4180 parser for an export: BOM required, CRLF rows. Returns rows of cells (header first). */
export function parseCsvText(text: string): string[][] {
  if (!text.startsWith('﻿')) throw new Error('CSV has no BOM');
  const src = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (q) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && src[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += ch;
  }
  if (cell !== '' || row.length) throw new Error('CSV does not end with CRLF');
  return rows;
}

/** header + records as objects (TOTAL lines included, they are ordinary rows with most cells empty). */
export function csvRecords(rows: string[][]): Array<Record<string, string>> {
  const [head, ...rest] = rows;
  return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
}

export const COMMISSION_REASONS = `('REFERRAL','TEAM','GLOBAL','LOYALTY')`;

/**
 * Invariants that must hold after EVERY refund scenario (money first):
 *  1 per user: net of the commission ledger (meta.points: credits minus reverse rows) = net of the commission wallet transactions
 *  2 every wallet balance = sum of its signed transactions; only a clawback may drive it negative
 *  3 no duplicate idempotency key, no duplicate reverse step (original row, order, refundedCents)
 *  4 every row has a source: commission wallet tx -> ledger row, reverse row -> original row, REFERRAL -> an existing order
 */
export async function assertMoneyInvariants(ds: DataSource): Promise<void> {
  const ledger = (await ds.query(
    `SELECT beneficiary_user_id AS u, COALESCE(SUM(CASE
        WHEN meta->>'reversal' = 'true' THEN -ROUND((meta->>'points')::numeric * 100)
        WHEN status = 'CREDITED' OR (status = 'VOID' AND wallet_tx_id IS NOT NULL) THEN ROUND((meta->>'points')::numeric * 100)
        ELSE 0 END), 0)::text AS net FROM commission_ledger GROUP BY 1`,
  )) as Array<{ u: string; net: string }>;
  const wallet = (await ds.query(
    `SELECT user_id AS u, COALESCE(SUM(CASE WHEN direction = 'IN' THEN ROUND(amount * 100) ELSE -ROUND(amount * 100) END), 0)::text AS net
       FROM wallet_transactions WHERE reason IN ${COMMISSION_REASONS} GROUP BY 1`,
  )) as Array<{ u: string; net: string }>;
  const l = new Map(ledger.map((r) => [r.u, BigInt(r.net)]));
  const w = new Map(wallet.map((r) => [r.u, BigInt(r.net)]));
  for (const u of new Set([...l.keys(), ...w.keys()])) {
    expect({ user: u, ledger: l.get(u) ?? 0n }).toEqual({ user: u, ledger: w.get(u) ?? 0n });
  }

  expect(
    await ds.query(
      `SELECT w.user_id FROM wallets w LEFT JOIN wallet_transactions t ON t.user_id = w.user_id
        GROUP BY w.user_id, w.available_balance
        HAVING w.available_balance <> COALESCE(SUM(CASE WHEN t.direction = 'IN' THEN t.amount ELSE -t.amount END), 0)`,
    ),
  ).toEqual([]);
  // MQ-04: only a commission clawback may take a wallet (further) below zero; frozen never is
  expect(await ds.query(`SELECT user_id FROM wallets WHERE frozen_balance < 0`)).toEqual([]);
  expect(await ds.query(`SELECT id FROM wallet_transactions WHERE frozen_after < 0 OR (direction = 'OUT' AND available_after < 0 AND meta->>'reversal' IS DISTINCT FROM 'true')`)).toEqual([]);

  expect(await ds.query(`SELECT idempotency_key FROM commission_ledger GROUP BY 1 HAVING COUNT(*) > 1`)).toEqual([]);
  expect(
    await ds.query(
      `SELECT meta->>'originalLedgerId' AS o, meta->>'orderId' AS ord, meta->>'refundedCents' AS rc
         FROM commission_ledger WHERE meta->>'reversal' = 'true' AND meta->>'refundedCents' IS NOT NULL
        GROUP BY 1, 2, 3 HAVING COUNT(*) > 1`,
    ),
  ).toEqual([]);

  expect(
    await ds.query(
      `SELECT t.id FROM wallet_transactions t LEFT JOIN commission_ledger c ON c.id = t.ref_id
        WHERE t.reason IN ${COMMISSION_REASONS} AND t.ref_type IN ('commission_ledger', 'commission_ledger_reverse') AND c.id IS NULL`,
    ),
  ).toEqual([]);
  expect(
    await ds.query(
      `SELECT t.id FROM wallet_transactions t WHERE t.reason IN ${COMMISSION_REASONS} AND (t.ref_id IS NULL OR t.ref_type NOT IN ('commission_ledger', 'commission_ledger_reverse'))`,
    ),
  ).toEqual([]);
  expect(
    await ds.query(
      `SELECT r.id FROM commission_ledger r LEFT JOIN commission_ledger o ON o.id::text = r.meta->>'originalLedgerId'
        WHERE r.meta->>'reversal' = 'true' AND o.id IS NULL`,
    ),
  ).toEqual([]);
  expect(
    await ds.query(
      `SELECT c.id FROM commission_ledger c LEFT JOIN orders o ON o.id = c.source_order_id
        WHERE c.type = 'REFERRAL' AND (c.source_order_id IS NULL OR o.id IS NULL)`,
    ),
  ).toEqual([]);
}
