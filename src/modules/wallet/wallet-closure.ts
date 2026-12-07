import { EntityManager } from 'typeorm';
import { AccountWalletNotSettledException } from '../../common/errors/domain.exceptions';

/**
 * MQ-13: an account with points (more or less than zero, available or frozen) or a withdrawal still in progress
 * cannot be closed. Locks the wallet row when called inside a transaction.
 */
export async function assertWalletSettled(m: EntityManager, userId: string): Promise<void> {
  const [wallet]: Array<{ available: string; frozen: string }> = await m.query(
    `SELECT available_balance::text AS available, frozen_balance::text AS frozen FROM wallets WHERE user_id = $1 FOR UPDATE`,
    [userId],
  );
  const [open]: Array<{ n: number }> = await m.query(
    `SELECT count(*)::int AS n FROM payout_requests
      WHERE user_id = $1 AND status IN ('PENDING', 'APPROVED', 'PROCESSING', 'PAID_UNRECONCILED')`,
    [userId],
  );
  const available = wallet?.available ?? '0';
  const frozen = wallet?.frozen ?? '0';
  if (Number(available) !== 0 || Number(frozen) !== 0 || open.n > 0) {
    throw new AccountWalletNotSettledException({ walletBalance: available, frozenBalance: frozen, pendingPayouts: open.n });
  }
}
