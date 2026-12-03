/**
 * SQL of the commission export, shared by the export service and the migration that indexes it (the planner
 * matches an expression index only when the query repeats the same expression). `a` is the table alias.
 *
 *  - REVERSAL: a reverse row (negative).
 *  - CREDIT: a credited row, dated by `credited_at` (the wallet transaction instant, see CommissionLedgerService).
 *  - PENDING / VOID: dated by creation, informational only.
 */
export const movementSql = (a = 'cl') => `CASE
      WHEN ${a}.meta->>'reversal' = 'true' THEN 'REVERSAL'
      WHEN ${a}.status = 'CREDITED' OR ${a}.credited_at IS NOT NULL OR ${a}.wallet_tx_id IS NOT NULL THEN 'CREDIT'
      WHEN ${a}.status = 'PENDING' THEN 'PENDING'
      ELSE 'VOID' END`;

export const movementAtSql = (a = 'cl') =>
  `CASE WHEN (${movementSql(a)}) = 'CREDIT' THEN COALESCE(${a}.credited_at, ${a}.created_at) ELSE ${a}.created_at END`;

export const grossSql = (a = 'cl') =>
  `COALESCE(CASE WHEN ${a}.meta->'refund'->>'grossTwdCents' ~ '^[0-9]+$' THEN (${a}.meta->'refund'->>'grossTwdCents')::bigint END, round(${a}.payout_amount * 100)::bigint)`;

/** TWD cut while the row was still held (before it was credited): never reached the wallet. */
export const heldCutSql = (
  a = 'cl',
) => `CASE WHEN ${a}.meta->'refund'->>'credited' = 'true'
      THEN COALESCE(CASE WHEN ${a}.meta->'refund'->>'racTotal' ~ '^[0-9]+$' THEN (${a}.meta->'refund'->>'racTotal')::bigint END, 0)
      ELSE COALESCE((SELECT SUM(CASE WHEN e.v->>'reducedTwd' ~ '^[0-9]+$' THEN (e.v->>'reducedTwd')::bigint ELSE 0 END)
                     FROM jsonb_each(CASE WHEN jsonb_typeof(${a}.meta->'refund'->'byOrder') = 'object' THEN ${a}.meta->'refund'->'byOrder' ELSE '{}'::jsonb END) AS e(k, v)), 0) END`;

/** The original row of a reverse row (`meta.originalLedgerId`), joined as alias `orig`. */
export const ORIGINAL_JOIN = `LEFT JOIN commission_ledger orig ON orig.id = CASE WHEN cl.meta->>'originalLedgerId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (cl.meta->>'originalLedgerId')::uuid END`;

/**
 * Wallet TWD of one row: a CREDIT is gross minus the held cut; a REVERSAL is minus its payout, except the
 * reversal that was the FIRST debit of a fully voided row (its payout is the whole gross, but the held cut never
 * reached the wallet): then minus (gross - held cut) of the original.
 */
export const walletTwdSql = () => `CASE (${movementSql('cl')})
      WHEN 'CREDIT' THEN ${grossSql('cl')} - ${heldCutSql('cl')}
      WHEN 'REVERSAL' THEN -(round(cl.payout_amount * 100)::bigint
        - CASE WHEN orig.id IS NOT NULL AND round(cl.payout_amount * 100)::bigint = ${grossSql('orig')} THEN ${heldCutSql('orig')} ELSE 0::bigint END)
      ELSE 0::bigint END`;

/**
 * Rows whose MQ-03 rounding difference counts: bonuses that are paid or held, and bonuses below one point (unless their
 * order was refunded). A refunded bonus takes its difference with it. `o` is the alias of the source order.
 */
export const roundingAppliesSql = (a = 'cl', o = 'o') =>
  `(${a}.meta->'rounding' IS NOT NULL AND (${a}.status IN ('CREDITED', 'PENDING')
      OR (${a}.meta->>'voidReason' = 'below_one_point' AND ${o}.status IS DISTINCT FROM 'REFUNDED')))`;
