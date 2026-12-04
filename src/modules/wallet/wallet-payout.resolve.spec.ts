import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MlmUserPayoutInvalidStatusException } from '../../common/errors/domain.exceptions';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ForbiddenActionException, PayoutPaidCannotFailException, PayoutSentToBankCannotFailException } from '../../common/errors/domain.exceptions';
import { WalletPayoutService } from './wallet-payout.service';

type Row = Record<string, any>;

/**
 * Fake DB with real pessimistic-lock semantics: transactions are serialized by a
 * mutex (the "row lock"), work on a draft copy and only commit on success
 * (rollback = discard), so interleavings and failed settlements are faithful.
 */
function harness(initial: Partial<Row> = {}) {
  const db: Row = {
    id: 'p1',
    userId: 'u1',
    amount: '31.00',
    fiatAmount: '1000.00',
    status: PayoutRequestStatus.APPROVED,
    gatewayRef: null,
    ...initial,
  };
  // Row lock model: only a transaction that asks for `pessimistic_write`
  // (setLock) serializes on the row, holds it to the end of the transaction and
  // then re-reads the latest committed row. A transaction that never locks works
  // on its start-of-transaction snapshot and its commit overwrites the row, so a
  // missing lock is observable (WP16).
  let rowTail: Promise<void> = Promise.resolve();
  const lockedBeforeGateway: string[] = [];
  const lockModes: Array<{ status: string; mode: string }> = [];
  const payouts: any = {
    findOne: jest.fn(async () => ({ ...db })),
    manager: {
      transaction: jest.fn(async (fn: (em: unknown) => Promise<unknown>) => {
        const draft: Row = { ...db };
        let release: (() => void) | null = null;
        const acquire = async () => {
          if (release) return;
          const prev = rowTail;
          let r!: () => void;
          const mine = new Promise<void>((res) => (r = res));
          rowTail = prev.then(() => mine);
          await prev;
          release = r;
          Object.assign(draft, db); // locked read sees the latest committed row
        };
        const em = {
          getRepository: () => ({
            createQueryBuilder: () => {
              let wantLock = false;
              const qb: any = {
                setLock: (mode: string) => {
                  lockModes.push({ status: draft.status, mode });
                  wantLock = mode === 'pessimistic_write';
                  return qb;
                },
                where: () => qb,
                getOne: async () => {
                  if (wantLock) await acquire();
                  await new Promise((res) => setImmediate(res));
                  return draft;
                },
              };
              return qb;
            },
            save: async (x: Row) => x,
          }),
        };
        try {
          const out = await fn(em);
          Object.assign(db, draft);
          return out;
        } finally {
          (release as null | (() => void))?.();
        }
      }),
    },
  };
  const ledger = {
    releaseFrozen: jest.fn().mockResolvedValue(undefined),
    completeFrozen: jest.fn().mockResolvedValue(undefined),
  };
  const gateway = {
    transfer: jest.fn(async (_i: Row) => {
      lockedBeforeGateway.push(db.status);
      return { success: true as const, gatewayRef: 'REF-1' };
    }),
  };
  const notify = {
    toUser: jest.fn().mockResolvedValue(undefined),
    toPayoutStaff: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const svc = new WalletPayoutService(
    payouts,
    ledger as never,
    {} as never,
    notify as never,
    audit as never,
    gateway as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { svc, db, payouts, ledger, gateway, notify, audit, lockedBeforeGateway, lockModes };
}

const admin: AuthUser = {
  id: 'adm',
  email: 'adm@x.io',
  roles: [UserRole.ADMIN],
  status: UserStatus.ACTIVE,
};

const superAdmin: AuthUser = {
  id: 'root',
  email: 'root@x.io',
  roles: [UserRole.SUPER_ADMIN],
  status: UserStatus.ACTIVE,
};

describe('WalletPayoutService.resolve (payout-resolve)', () => {
  it('PAID_UNRECONCILED -> COMPLETED: completeFrozen once, keeps the gateway ref, audit + notifications', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: 'REF-9', rejectionReason: 'x' });
    const res = await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'bank statement shows REF-9' });
    expect(res.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(res.data.gatewayRef).toBe('REF-9');
    expect(res.data.rejectionReason).toBeNull();
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.completeFrozen).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u1', amount: '31.00', refId: 'p1' }),
      expect.anything(),
    );
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.wallet.payout.resolve',
        reason: 'bank statement shows REF-9',
        meta: expect.objectContaining({ resolution: 'COMPLETED', previousStatus: 'PAID_UNRECONCILED' }),
      }),
    );
    expect(h.notify.toUser).toHaveBeenCalledTimes(1);
    expect(h.notify.toPayoutStaff).toHaveBeenCalledTimes(1);
  });

  it('PROCESSING -> COMPLETED needs a gateway ref; with one it completes', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'checked bank' }),
    ).rejects.toMatchObject({ code: 'PAYOUT_GATEWAY_REF_REQUIRED' });
    expect(h.ledger.completeFrozen).not.toHaveBeenCalled();
    expect(h.db.status).toBe(PayoutRequestStatus.PROCESSING);

    const res = await h.svc.resolve(superAdmin, 'p1', {
      outcome: 'COMPLETED',
      gatewayRef: 'BANK-77',
      note: 'checked bank',
    });
    expect(res.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(res.data.gatewayRef).toBe('BANK-77');
  });

  it('L1: PROCESSING -> FAILED is refused with PAYOUT_SENT_TO_BANK_CANNOT_FAIL: no ledger move, no notification, row untouched', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'no debit on statement' }),
    ).rejects.toMatchObject({ code: 'PAYOUT_SENT_TO_BANK_CANNOT_FAIL', status: 409 });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'no debit on statement' }),
    ).rejects.toBeInstanceOf(PayoutSentToBankCannotFailException);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.ledger.completeFrozen).not.toHaveBeenCalled();
    expect(h.notify.toUser).not.toHaveBeenCalled();
    expect(h.audit.info).not.toHaveBeenCalled();
    expect(h.db.status).toBe(PayoutRequestStatus.PROCESSING);
    expect(h.db.gatewayRef).toBeNull();
  });

  it('L1: after the bank is checked, PROCESSING -> COMPLETED (with the bank ref) still works', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    await expect(h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'first guess' })).rejects.toBeDefined();
    const res = await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'BANK-1', note: 'statement shows BANK-1' });
    expect(res.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it.each([
    PayoutRequestStatus.PENDING,
    PayoutRequestStatus.APPROVED,
    PayoutRequestStatus.REJECTED,
  ])('refuses a %s payout and touches no money', async (status) => {
    const h = harness({ status });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'because' }),
    ).rejects.toBeInstanceOf(MlmUserPayoutInvalidStatusException);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.ledger.completeFrozen).not.toHaveBeenCalled();
    expect(h.db.status).toBe(status);
  });

  it('is idempotent: repeating the same outcome does not move money or notify again', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: 'R' });
    await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'first' });
    h.notify.toUser.mockClear();
    h.audit.info.mockClear();
    const again = await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'second' });
    expect(again.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.notify.toUser).not.toHaveBeenCalled();
    expect(h.audit.info).not.toHaveBeenCalled();
  });

  it('the opposite outcome on a resolved payout is a 409', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: 'R' });
    await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'first' });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'second' }),
    ).rejects.toBeInstanceOf(MlmUserPayoutInvalidStatusException);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it('two simultaneous resolves move the money exactly once (row lock)', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    const results = await Promise.allSettled([
      h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'run one' }),
      h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'run two' }),
    ]);
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
  });

  it('L1: simultaneous FAILED + COMPLETED on PROCESSING: COMPLETED wins, FAILED never releases', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    const [c, f] = await Promise.allSettled([
      h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'bank yes' }),
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'bank no' }),
    ]);
    expect(c.status).toBe('fulfilled');
    expect(f.status).toBe('rejected');
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.db.status).toBe(PayoutRequestStatus.COMPLETED);
  });

  it('a failing ledger move rolls the status change back', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    h.ledger.completeFrozen.mockRejectedValueOnce(new Error('ledger down'));
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'try it' }),
    ).rejects.toThrow('ledger down');
    expect(h.db.status).toBe(PayoutRequestStatus.PROCESSING);
  });

  it('maker-checker: the payout owner cannot resolve their own payout unless SUPER_ADMIN', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    const owner: AuthUser = { ...admin, id: 'u1' };
    await expect(
      h.svc.resolve(owner, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'mine!' }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    const rootOwner: AuthUser = { ...superAdmin, id: 'u1' };
    await h.svc.resolve(rootOwner, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'mine!' });
    expect(h.audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ meta: expect.objectContaining({ selfApproved: true }) }),
    );
  });

  it('L1: resolve FAILED during an in-flight process() is refused; the gateway then pays and the payout completes once', async () => {
    const h = harness({ status: PayoutRequestStatus.APPROVED });
    let releaseGateway!: () => void;
    const gate = new Promise<void>((res) => (releaseGateway = res));
    h.gateway.transfer.mockImplementationOnce(async () => {
      await gate;
      return { success: true as const, gatewayRef: 'LATE-REF' };
    });
    const processing = h.svc.process(admin, 'p1');
    while (h.db.status !== PayoutRequestStatus.PROCESSING) {
      await new Promise((r) => setImmediate(r));
    }
    const refused = await h.svc
      .resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'gateway hung, no debit' })
      .then(() => null, (e: unknown) => e);
    releaseGateway();
    expect(refused).toBeInstanceOf(PayoutSentToBankCannotFailException);
    const res = await processing;
    expect(res.message).toBe('Payout processed');
    expect(h.db.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(h.db.gatewayRef).toBe('LATE-REF');
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.audit.error).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.wallet.payout.paid_after_manual_resolve' }),
    );
  });

  it('resolve COMPLETED during an in-flight process(): a late gateway success is flagged and never moves the wallet twice', async () => {
    const h = harness({ status: PayoutRequestStatus.APPROVED });
    let releaseGateway!: () => void;
    const gate = new Promise<void>((res) => (releaseGateway = res));
    h.gateway.transfer.mockImplementationOnce(async () => {
      await gate;
      return { success: true as const, gatewayRef: 'LATE-REF' };
    });

    const processing = h.svc.process(admin, 'p1');
    // wait until process() has claimed the row and is inside the gateway call
    while (h.db.status !== PayoutRequestStatus.PROCESSING) {
      await new Promise((r) => setImmediate(r));
    }
    await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'OPS-REF', note: 'bank shows the debit' });
    expect(h.db.status).toBe(PayoutRequestStatus.COMPLETED);

    releaseGateway();
    const res = await processing;

    expect(h.db.status).toBe(PayoutRequestStatus.COMPLETED); // not PAID_UNRECONCILED
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.wallet.payout.paid_after_manual_resolve',
        meta: expect.objectContaining({ gatewayRef: 'LATE-REF', currentStatus: PayoutRequestStatus.COMPLETED }),
      }),
    );
    expect(h.notify.toPayoutStaff).toHaveBeenCalledWith(
      'Withdrawal PAID after manual resolve',
      expect.stringContaining('LATE-REF'),
      expect.anything(),
      expect.anything(),
    );
    expect(res.message).toMatch(/already been resolved manually/);

    // a later FAILED cannot release funds that were already completed
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'try again' }),
    ).rejects.toBeInstanceOf(MlmUserPayoutInvalidStatusException);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it('F2: FAILED on PAID_UNRECONCILED is refused (the bank paid): no ledger move, row untouched', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: 'REF-9' });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'looks wrong' }),
    ).rejects.toMatchObject({ code: 'PAYOUT_PAID_CANNOT_FAIL' });
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
    expect(h.db.status).toBe(PayoutRequestStatus.PAID_UNRECONCILED);
  });

  it('F2: FAILED on a PROCESSING row that already has a gateway reference is refused too', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING, gatewayRef: 'REF-1' });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'looks wrong' }),
    ).rejects.toBeInstanceOf(PayoutPaidCannotFailException);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it('N53: FAILED on PAID_UNRECONCILED is refused even if the row somehow has no gatewayRef', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: null });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: 'no ref on row' }),
    ).rejects.toMatchObject({ code: 'PAYOUT_PAID_CANNOT_FAIL' });
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it('F2: COMPLETED on PAID_UNRECONCILED still works', async () => {
    const h = harness({ status: PayoutRequestStatus.PAID_UNRECONCILED, gatewayRef: 'REF-9' });
    const res = await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', note: 'seen on statement' });
    expect(res.data.status).toBe(PayoutRequestStatus.COMPLETED);
  });

  it('B71: a whitespace-only note is rejected by the service', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    await expect(
      h.svc.resolve(superAdmin, 'p1', { outcome: 'FAILED', note: '    ' }),
    ).rejects.toThrow(/note must be at least 3/);
    expect(h.ledger.releaseFrozen).not.toHaveBeenCalled();
  });

  it('a notification failure after commit does not fail the resolve; it is audited', async () => {
    const h = harness({ status: PayoutRequestStatus.PROCESSING });
    h.notify.toUser.mockRejectedValueOnce(new Error('smtp down'));
    const res = await h.svc.resolve(superAdmin, 'p1', { outcome: 'COMPLETED', gatewayRef: 'R1', note: 'debit seen' });
    expect(res.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.wallet.payout.resolve_notify', reason: 'smtp down' }),
    );
  });
});
