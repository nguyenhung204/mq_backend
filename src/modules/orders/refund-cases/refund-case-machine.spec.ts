import {
  RefundCaseEventKind as K,
  RefundCaseStatus as S,
} from './refund-case.constants';
import {
  ACTION_ACTOR,
  isRepeat,
  nextStatus,
  OVERRIDE_ROLES,
  overrideOnBehalfOf,
  UserAction,
} from './refund-case-machine';

const ACTIONS: UserAction[] = [
  K.SELLER_MARK_PAID,
  K.BUYER_CONFIRM,
  K.BUYER_DISPUTE,
];

describe('refund case machine (INV-R2 / INV-R3, pure)', () => {
  it('allows exactly the documented transitions and nothing else (no skipping)', () => {
    const allowed: Array<[S, UserAction, S]> = [
      [S.OPEN, K.SELLER_MARK_PAID, S.SELLER_MARKED_PAID],
      [S.BUYER_DISPUTED, K.SELLER_MARK_PAID, S.SELLER_MARKED_PAID],
      [S.SELLER_MARKED_PAID, K.BUYER_CONFIRM, S.BUYER_CONFIRMED],
      [S.BUYER_DISPUTED, K.BUYER_CONFIRM, S.BUYER_CONFIRMED],
      [S.SELLER_MARKED_PAID, K.BUYER_DISPUTE, S.BUYER_DISPUTED],
    ];
    for (const status of Object.values(S)) {
      for (const action of ACTIONS) {
        const expected =
          allowed.find(([f, a]) => f === status && a === action)?.[2] ?? null;
        expect({ status, action, to: nextStatus(status, action) }).toEqual({
          status,
          action,
          to: expected,
        });
      }
    }
  });

  it('a terminal CLOSED case accepts no user action', () => {
    for (const a of ACTIONS) expect(nextStatus(S.CLOSED, a)).toBeNull();
  });

  it('who may act: marking paid is the seller, confirming and disputing the buyer; override is ADMIN / SUPER_ADMIN', () => {
    expect(ACTION_ACTOR).toEqual({
      [K.SELLER_MARK_PAID]: 'SELLER',
      [K.BUYER_CONFIRM]: 'BUYER',
      [K.BUYER_DISPUTE]: 'BUYER',
    });
    expect([...OVERRIDE_ROLES]).toEqual(['ADMIN', 'SUPER_ADMIN']);
  });

  it('repeats are recognised only when the result is already in place', () => {
    expect(isRepeat(S.SELLER_MARKED_PAID, K.SELLER_MARK_PAID, false)).toBe(
      true,
    );
    expect(isRepeat(S.OPEN, K.SELLER_MARK_PAID, false)).toBe(false);
    expect(isRepeat(S.BUYER_DISPUTED, K.BUYER_DISPUTE, false)).toBe(true);
    expect(isRepeat(S.CLOSED, K.BUYER_CONFIRM, true)).toBe(true);
    // closed by an override without the buyer's confirmation: the buyer's confirm is NOT a repeat
    expect(isRepeat(S.CLOSED, K.BUYER_CONFIRM, false)).toBe(false);
    expect(isRepeat(S.OPEN, K.BUYER_CONFIRM, true)).toBe(false);
  });

  it('override on-behalf-of follows the target status', () => {
    expect(overrideOnBehalfOf(S.SELLER_MARKED_PAID)).toBe('SELLER');
    expect(overrideOnBehalfOf(S.BUYER_CONFIRMED)).toBe('BUYER');
    expect(overrideOnBehalfOf(S.BUYER_DISPUTED)).toBe('BUYER');
    expect(overrideOnBehalfOf(S.OPEN)).toBeNull();
    expect(overrideOnBehalfOf(S.CLOSED)).toBeNull();
  });
});
