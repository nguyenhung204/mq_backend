/**
 * What an operator does with the test accounts on a server that is in use (QA round UI, 2026-12-17: SEC-01, UI-17, UI-18, Q-10).
 * It only ever touches the accounts of TEST_ACCOUNT_EMAILS, never a customer account or the owner's own admin.
 */
import * as argon2 from 'argon2';
import { DataSource, EntityManager } from 'typeorm';
import { UserStatus } from '../../common/constants/user-status';
import { SEED_OPENING_POINTS, SEED_OPENING_REF, TEST_ACCOUNT_EMAILS } from './test-accounts';

/** the password older versions of the seed used when TEST_ACCOUNTS_PASSWORD was not set */
const OLD_DEFAULT_PASSWORD = 'Test@1234';
/** accounts with no shop and no reason to hold a rank (a..d keep theirs: they exist to test TEAM / GLOBAL) */
const RANK_0_EMAILS = ['sa', 'ad', 'ke', 'cs', 'kho', 'cs1', 'kho1', 'ke1', 'moi', 'khoa', 'mua'].map((l) => `${l}@mq.com`);

type Db = DataSource | EntityManager;

/** Opening points the old seed wrote straight into the balance: the balance before the first ledger row, when no row explains it. */
async function missingOpenings(db: Db): Promise<Array<{ email: string; walletId: string; userId: string; amount: string }>> {
  const rows: Array<{ email: string; wallet_id: string; user_id: string; opening: string }> = await db.query(
    `SELECT u.email, w.id AS wallet_id, w.user_id,
            COALESCE(f.available_after + f.frozen_after - CASE WHEN f.reason IN ('WITHDRAW_FREEZE','WITHDRAW_RELEASE') THEN 0
                                                               WHEN f.direction = 'IN' THEN f.amount ELSE -f.amount END,
                     w.available_balance + w.frozen_balance)::numeric(14,2)::text AS opening
       FROM wallets w JOIN users u ON u.id = w.user_id
       LEFT JOIN LATERAL (SELECT * FROM wallet_transactions t WHERE t.wallet_id = w.id ORDER BY t.created_at, t.id LIMIT 1) f ON true
      WHERE u.email = ANY($1) ORDER BY u.email`,
    [Object.keys(SEED_OPENING_POINTS)],
  );
  return rows
    .filter((r) => r.opening === SEED_OPENING_POINTS[r.email])
    .map((r) => ({ email: r.email, walletId: r.wallet_id, userId: r.user_id, amount: r.opening }));
}

/** Read only. */
export async function checkTestAccounts(ds: DataSource) {
  const users: Array<{ email: string; status: UserStatus; password_hash: string; mlm_rank: number }> = await ds.query(
    `SELECT email, status, password_hash, mlm_rank FROM users WHERE email = ANY($1) ORDER BY email`,
    [TEST_ACCOUNT_EMAILS],
  );
  const defaultPassword: string[] = [];
  for (const u of users) {
    if (u.status === UserStatus.ACTIVE && (await argon2.verify(u.password_hash, OLD_DEFAULT_PASSWORD).catch(() => false))) {
      defaultPassword.push(u.email);
    }
  }
  const [partial] = await ds.query(
    `SELECT count(DISTINCT o.id)::int AS n FROM rma_requests r JOIN orders o ON o.id = r.order_id
      WHERE r.status = 'COMPLETED' AND r.refund_amount IS NOT NULL AND r.refund_amount < o.total`,
  );
  return {
    active: users.filter((u) => u.status === UserStatus.ACTIVE).map((u) => u.email),
    defaultPassword,
    walletsWithoutOpeningRow: (await missingOpenings(ds)).map((w) => w.email),
    rankToReset: users.filter((u) => RANK_0_EMAILS.includes(u.email) && u.mlm_rank !== 0).map((u) => u.email),
    partialRefundOrders: Number(partial.n),
  };
}

/** New password for every test account that exists. Returns the user ids, so that the caller can end their sessions. */
export async function setTestPassword(ds: DataSource, password: string): Promise<string[]> {
  if (password.length < 12 || password === OLD_DEFAULT_PASSWORD) {
    throw new Error('The new password must have at least 12 characters');
  }
  const hash = await argon2.hash(password, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const [rows] = await ds.query(`UPDATE users SET password_hash = $1, updated_at = now() WHERE email = ANY($2) RETURNING id`, [
    hash,
    TEST_ACCOUNT_EMAILS,
  ]);
  return rows.map((r: { id: string }) => r.id);
}

/** Locks every test account (before go-live). Refuses when nobody else could administer the platform. */
export async function lockTestAccounts(ds: DataSource): Promise<string[]> {
  return ds.transaction(async (em) => {
    const [other] = await em.query(
      `SELECT count(*)::int AS n FROM users WHERE status = 'ACTIVE' AND 'SUPER_ADMIN' = ANY(string_to_array(roles, ',')) AND NOT (email = ANY($1))`,
      [TEST_ACCOUNT_EMAILS],
    );
    if (Number(other.n) === 0) {
      throw new Error('No other ACTIVE SUPER_ADMIN exists: create your own first, or nobody could administer the platform');
    }
    const [rows] = await em.query(
      `UPDATE users SET status = 'LOCKED', updated_at = now() WHERE email = ANY($1) AND status <> 'LOCKED' RETURNING id`,
      [TEST_ACCOUNT_EMAILS],
    );
    return rows.map((r: { id: string }) => r.id);
  });
}

/** UI-17 + UI-18: adds the missing opening row (no balance changes) and puts accounts without a shop back to rank 0. Safe to repeat. */
export async function fixTestData(ds: DataSource): Promise<{ openingRows: string[]; ranks: string[] }> {
  return ds.transaction(async (em) => {
    await em.query(`SELECT w.id FROM wallets w JOIN users u ON u.id = w.user_id WHERE u.email = ANY($1) ORDER BY w.id FOR UPDATE OF w`, [
      Object.keys(SEED_OPENING_POINTS),
    ]);
    const missing = await missingOpenings(em);
    for (const m of missing) {
      // dated when the wallet was made, so it comes before every later row
      await em.query(
        `INSERT INTO wallet_transactions (wallet_id, user_id, direction, reason, amount, available_after, frozen_after, ref_type, meta, created_at)
         SELECT w.id, w.user_id, 'IN', 'ADJUST', $2, $2, 0, $3, $4, w.created_at FROM wallets w WHERE w.id = $1`,
        [m.walletId, m.amount, SEED_OPENING_REF, JSON.stringify({ note: 'Test data: opening points' })],
      );
    }
    const [ranks] = await em.query(
      `UPDATE users u SET mlm_rank = 0, updated_at = now() WHERE u.email = ANY($1) AND u.mlm_rank <> 0
          AND NOT EXISTS (SELECT 1 FROM shops s WHERE s.owner_id = u.id AND s.status = 'APPROVED') RETURNING u.email`,
      [RANK_0_EMAILS],
    );
    return { openingRows: missing.map((m) => m.email), ranks: ranks.map((r: { email: string }) => r.email).sort() };
  });
}
