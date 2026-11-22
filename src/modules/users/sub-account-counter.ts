import { EntityManager } from 'typeorm';

/**
 * C4 counter pattern: `users.sub_account_count` is changed ONLY by these conditional UPDATEs, always on the manager of the
 * transaction that also creates / deletes the sub-account, and (for the increment) after the owner row was locked.
 */

/** +1 when the owner holds fewer than `cap` live sub-accounts. Returns false when the cap is reached (0 rows updated). */
export async function claimSubAccountSlot(
  m: EntityManager,
  parentId: string,
  cap: number,
): Promise<boolean> {
  // the postgres driver answers an UPDATE with [rows, affectedCount]
  const [, affected] = (await m.query(
    `UPDATE users SET sub_account_count = sub_account_count + 1
      WHERE id = $1 AND sub_account_count < $2`,
    [parentId, cap],
  )) as [unknown[], number];
  return affected > 0;
}

/** -1 (never below 0): the owner gets the slot of a deleted sub-account back. */
export async function releaseSubAccountSlot(
  m: EntityManager,
  parentId: string,
): Promise<void> {
  await m.query(
    `UPDATE users SET sub_account_count = sub_account_count - 1
      WHERE id = $1 AND sub_account_count > 0`,
    [parentId],
  );
}

/** C4: an owner who is deleted or suspended can no longer take new sub-accounts: his open invite links die with that. */
export async function revokePendingInvites(m: EntityManager, parentId: string): Promise<void> {
  await m.query(
    `UPDATE sub_account_invites SET status = 'REVOKED', revoked_at = now()
      WHERE parent_id = $1 AND status = 'PENDING'`,
    [parentId],
  );
}
