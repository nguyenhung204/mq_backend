import { DataSource } from 'typeorm';

/**
 * C4: consistency checks between the four places that describe the account tree (users.parent_account_id,
 * users.root_account_id, users.referrer_id, the mlm_closure rows) and the counter users.sub_account_count.
 *
 * Each query returns the OFFENDING rows (empty = consistent). They are plain read-only SQL: run them from a spec, from
 * `checkSubAccountConsistency(ds)` or paste one into psql. Only live (non-DELETED) accounts are judged: a deleted
 * sub-account keeps its parent_account_id / referrer_id for history while the delete listener detaches it from the closure.
 */
export const SUB_ACCOUNT_CONSISTENCY_CHECKS: Record<string, string> = {
  /** sub_account_count must equal the number of live direct children */
  counter_mismatch: `
    SELECT p.id, p.sub_account_count AS stored, COALESCE(c.n, 0)::int AS actual
      FROM users p
      LEFT JOIN (SELECT parent_account_id, COUNT(*) AS n FROM users
                  WHERE parent_account_id IS NOT NULL AND status <> 'DELETED' GROUP BY 1) c ON c.parent_account_id = p.id
     WHERE p.sub_account_count <> COALESCE(c.n, 0)`,
  /** a live sub-account is referred by its owner */
  referrer_mismatch: `
    SELECT id, referrer_id, parent_account_id FROM users
     WHERE parent_account_id IS NOT NULL AND status <> 'DELETED' AND referrer_id IS DISTINCT FROM parent_account_id`,
  /** root_account_id = the top of the parent chain (independent recursive oracle) */
  root_mismatch: `
    WITH RECURSIVE up AS (
      SELECT id, id AS top, 0 AS hops FROM users WHERE parent_account_id IS NULL
      UNION ALL
      SELECT u.id, up.top, up.hops + 1 FROM users u JOIN up ON u.parent_account_id = up.id WHERE up.hops < 500
    )
    SELECT u.id, u.root_account_id AS stored, up.top AS expected
      FROM users u JOIN up ON up.id = u.id
     WHERE u.root_account_id IS DISTINCT FROM up.top`,
  /** accounts that are not reachable from a root (a cycle in the parent chain would show up here) */
  unreachable_from_root: `
    WITH RECURSIVE up AS (
      SELECT id, 0 AS hops FROM users WHERE parent_account_id IS NULL
      UNION ALL
      SELECT u.id, up.hops + 1 FROM users u JOIN up ON u.parent_account_id = up.id WHERE up.hops < 500
    )
    SELECT u.id FROM users u WHERE NOT EXISTS (SELECT 1 FROM up WHERE up.id = u.id)`,
  /** the closure of every live user holds exactly its referrer chain, with the right distances */
  closure_vs_referrer: `
    WITH RECURSIVE chain AS (
      SELECT u.id AS node, u.referrer_id AS anc, 1 AS dist FROM users u
       WHERE u.status <> 'DELETED' AND u.referrer_id IS NOT NULL
      UNION ALL
      SELECT c.node, r.referrer_id, c.dist + 1 FROM chain c JOIN users r ON r.id = c.anc
       WHERE r.referrer_id IS NOT NULL AND c.dist < 500
    ),
    missing AS (
      SELECT c.node, c.anc, c.dist FROM chain c
       WHERE NOT EXISTS (SELECT 1 FROM mlm_closure m WHERE m.descendant_id = c.node AND m.ancestor_id = c.anc AND m.depth = c.dist)
    ),
    extra AS (
      SELECT m.descendant_id AS node, m.ancestor_id AS anc, m.depth AS dist FROM mlm_closure m
        JOIN users u ON u.id = m.descendant_id AND u.status <> 'DELETED'
       WHERE m.depth > 0
         AND NOT EXISTS (SELECT 1 FROM chain c WHERE c.node = m.descendant_id AND c.anc = m.ancestor_id AND c.dist = m.depth)
    )
    SELECT 'missing' AS kind, node, anc, dist FROM missing
    UNION ALL SELECT 'extra', node, anc, dist FROM extra`,
};

export type SubAccountConsistencyReport = Record<string, Array<Record<string, unknown>>>;

/** Runs every check; an empty array per check name means consistent. */
export async function checkSubAccountConsistency(
  ds: Pick<DataSource, 'query'>,
): Promise<SubAccountConsistencyReport> {
  const out: SubAccountConsistencyReport = {};
  for (const [name, sql] of Object.entries(SUB_ACCOUNT_CONSISTENCY_CHECKS)) {
    out[name] = (await ds.query(sql)) as Array<Record<string, unknown>>;
  }
  return out;
}

export function consistencyViolations(report: SubAccountConsistencyReport): string[] {
  return Object.entries(report)
    .filter(([, rows]) => rows.length > 0)
    .map(([name, rows]) => `${name}: ${rows.length} (e.g. ${JSON.stringify(rows[0])})`);
}
