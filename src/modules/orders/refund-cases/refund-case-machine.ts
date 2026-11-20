import {
  RefundCaseActorRole,
  RefundCaseEventKind,
  RefundCaseStatus as S,
} from './refund-case.constants';

/**
 * Pure transition rules of a refund case (C2-1, INV-R2 / INV-R3). No I/O: the service loads and
 * locks the row, asks this module what is allowed and writes the result.
 *
 *   OPEN --SELLER_MARK_PAID--> SELLER_MARKED_PAID --BUYER_CONFIRM--> BUYER_CONFIRMED --AUTO_CLOSE--> CLOSED
 *   BUYER_DISPUTED --SELLER_MARK_PAID--> SELLER_MARKED_PAID  (SELLER_MARKED_PAID --BUYER_DISPUTE--> BUYER_DISPUTED)
 *   BUYER_DISPUTED --BUYER_CONFIRM--> BUYER_CONFIRMED  (money arrived after all)
 *   ADMIN_OVERRIDE: ADMIN / SUPER_ADMIN, any status to any other status, reason mandatory.
 */
export type UserAction =
  | RefundCaseEventKind.SELLER_MARK_PAID
  | RefundCaseEventKind.BUYER_CONFIRM
  | RefundCaseEventKind.BUYER_DISPUTE;

const NEXT: Record<UserAction, Partial<Record<S, S>>> = {
  [RefundCaseEventKind.SELLER_MARK_PAID]: {
    [S.OPEN]: S.SELLER_MARKED_PAID,
    [S.BUYER_DISPUTED]: S.SELLER_MARKED_PAID,
  },
  [RefundCaseEventKind.BUYER_CONFIRM]: {
    [S.SELLER_MARKED_PAID]: S.BUYER_CONFIRMED,
    // the buyer disputed, then the money arrived after all
    [S.BUYER_DISPUTED]: S.BUYER_CONFIRMED,
  },
  [RefundCaseEventKind.BUYER_DISPUTE]: {
    [S.SELLER_MARKED_PAID]: S.BUYER_DISPUTED,
  },
};

/** Who may perform each user action (INV-R3). The override is for ADMIN / SUPER_ADMIN only. */
export const ACTION_ACTOR: Record<UserAction, RefundCaseActorRole> = {
  [RefundCaseEventKind.SELLER_MARK_PAID]: 'SELLER',
  [RefundCaseEventKind.BUYER_CONFIRM]: 'BUYER',
  [RefundCaseEventKind.BUYER_DISPUTE]: 'BUYER',
};
export const OVERRIDE_ROLES: readonly RefundCaseActorRole[] = [
  'ADMIN',
  'SUPER_ADMIN',
];

/** The status a user action leads to, or null when the action is illegal from `from`. */
export function nextStatus(from: S, action: UserAction): S | null {
  return NEXT[action][from] ?? null;
}

/**
 * Repeating an action whose result is already in place is a no-op (idempotent retry), not an error.
 * `confirmedByBuyer` tells a case closed by the buyer's confirmation from one closed another way.
 */
export function isRepeat(
  from: S,
  action: UserAction,
  confirmedByBuyer: boolean,
): boolean {
  switch (action) {
    case RefundCaseEventKind.SELLER_MARK_PAID:
      return from === S.SELLER_MARKED_PAID;
    case RefundCaseEventKind.BUYER_CONFIRM:
      return (
        (from === S.BUYER_CONFIRMED || from === S.CLOSED) && confirmedByBuyer
      );
    case RefundCaseEventKind.BUYER_DISPUTE:
      return from === S.BUYER_DISPUTED;
  }
}

export function overrideOnBehalfOf(to: S): 'BUYER' | 'SELLER' | null {
  if (to === S.SELLER_MARKED_PAID) return 'SELLER';
  if (to === S.BUYER_CONFIRMED || to === S.BUYER_DISPUTED) return 'BUYER';
  return null;
}
