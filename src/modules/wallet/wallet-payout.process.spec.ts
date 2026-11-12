import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MlmUserPayoutInvalidStatusException } from '../../common/errors/domain.exceptions';
import { AuthUser } from '../auth/strategies/jwt.strategy';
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
  let tail: Promise<unknown> = Promise.resolve();
  const lockedBeforeGateway: string[] = [];
  const lockModes: Array<{ status: string; mode: string }> = [];
  const payouts: any = {
    findOne: jest.fn(async () => ({ ...db })),
    manager: {
      transaction: jest.fn((fn: (em: unknown) => Promise<unknown>) => {
        const run = tail.then(async () => {
          const draft: Row = { ...db };
          const em = {
            getRepository: () => ({
              createQueryBuilder: () => {
                const qb: any = {
                  setLock: (mode: string) => {
                    lockModes.push({ status: draft.status, mode });
                    return qb;
                  },
                  where: () => qb,
                  getOne: async () => draft,
                };
                return qb;
              },
              save: async (x: Row) => x,
            }),
          };
          const out = await fn(em);
          Object.assign(db, draft);
          return out;
        });
        tail = run.catch(() => undefined);
        return run;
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
  );
  return { svc, db, payouts, ledger, gateway, notify, audit, lockedBeforeGateway, lockModes };
}

const admin: AuthUser = {
  id: 'adm',
  email: 'adm@x.io',
  roles: [UserRole.ADMIN],
  status: UserStatus.ACTIVE,
};

describe('WalletPayoutService.process (M6)', () => {
  it('claims PROCESSING before the gateway is called and sends fiat TWD + PTS explicitly', async () => {
    const h = harness();
    const r = await h.svc.process(admin, 'p1');
    expect(h.lockedBeforeGateway).toEqual([PayoutRequestStatus.PROCESSING]);
    expect(h.gateway.transfer).toHaveBeenCalledWith({
      payoutId: 'p1',
      userId: 'u1',
      amountPts: '31.00',
      fiatAmountTwd: '1000.00',
    });
    expect(r.data.status).toBe(PayoutRequestStatus.COMPLETED);
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
  });

  it('two concurrent process() calls: gateway is hit once, the loser gets a 409-style error', async () => {
    const h = harness();
    const results = await Promise.allSettled([
      h.svc.process(admin, 'p1'),
      h.svc.process(admin, 'p1'),
    ]);
    expect(h.gateway.transfer).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(MlmUserPayoutInvalidStatusException);
    expect(h.ledger.completeFrozen).toHaveBeenCalledTimes(1);
  });

  it('second sequential call after COMPLETED never reaches the gateway', async () => {
    const h = harness();
    await h.svc.process(admin, 'p1');
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).toHaveBeenCalledTimes(1);
  });

  it.each([
    PayoutRequestStatus.PENDING,
    PayoutRequestStatus.REJECTED,
    PayoutRequestStatus.PROCESSING,
    PayoutRequestStatus.PAID_UNRECONCILED,
  ])('status %s: rejected without calling the gateway', async (status) => {
    const h = harness({ status });
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).not.toHaveBeenCalled();
  });

  it('no fiat amount: fail closed, no gateway call, status unchanged', async () => {
    const h = harness({ fiatAmount: null });
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).not.toHaveBeenCalled();
    expect(h.db.status).toBe(PayoutRequestStatus.APPROVED);
  });

  it('approve lost the race to reject: process on REJECTED is refused (M7 consequence)', async () => {
    const h = harness({ status: PayoutRequestStatus.REJECTED });
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).not.toHaveBeenCalled();
  });

  it('gateway failure: PAY_FAILED + frozen released, no completeFrozen', async () => {
    const h = harness();
    h.gateway.transfer.mockResolvedValueOnce({ success: false, error: 'bank down' } as never);
    const r = await h.svc.process(admin, 'p1');
    expect(r.data.status).toBe(PayoutRequestStatus.PAY_FAILED);
    expect(h.ledger.releaseFrozen).toHaveBeenCalledTimes(1);
    expect(h.ledger.completeFrozen).not.toHaveBeenCalled();
  });

  it('completeFrozen fails after gateway success: PAID_UNRECONCILED + gatewayRef persisted, audited, staff notified', async () => {
    const h = harness();
    h.ledger.completeFrozen.mockRejectedValueOnce(new Error('frozen < amount'));
    const r = await h.svc.process(admin, 'p1');
    expect(h.gateway.transfer).toHaveBeenCalledTimes(1);
    expect(h.db.status).toBe(PayoutRequestStatus.PAID_UNRECONCILED);
    expect(h.db.gatewayRef).toBe('REF-1');
    expect(r.data.status).toBe(PayoutRequestStatus.PAID_UNRECONCILED);
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.wallet.payout.unreconciled',
        resourceId: 'p1',
        meta: expect.objectContaining({ gatewayRef: 'REF-1' }),
      }),
    );
    expect(h.notify.toPayoutStaff).toHaveBeenCalled();
    // and it cannot be paid again
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).toHaveBeenCalledTimes(1);
  });
});

describe('payout row lock mode (mutation guard)', () => {
  it('process claim and settle both take pessimistic_write', async () => {
    const h = harness();
    await h.svc.process(admin, 'p1');
    expect(h.lockModes).toEqual([
      { status: PayoutRequestStatus.APPROVED, mode: 'pessimistic_write' },
      { status: PayoutRequestStatus.PROCESSING, mode: 'pessimistic_write' },
    ]);
  });

  it('approve takes pessimistic_write', async () => {
    const h = harness({ status: PayoutRequestStatus.PENDING, userId: 'buyer' });
    await h.svc.approve(admin, 'p1');
    expect(h.lockModes).toEqual([
      { status: PayoutRequestStatus.PENDING, mode: 'pessimistic_write' },
    ]);
  });
});

describe('gateway exception (unknown outcome)', () => {
  it('stays PROCESSING (not re-sendable), audited and staff notified, error rethrown', async () => {
    const h = harness();
    h.gateway.transfer.mockRejectedValueOnce(new Error('ETIMEDOUT'));
    await expect(h.svc.process(admin, 'p1')).rejects.toThrow('ETIMEDOUT');
    expect(h.db.status).toBe(PayoutRequestStatus.PROCESSING);
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: 'p1',
        meta: { stage: 'gateway_exception_outcome_unknown' },
      }),
    );
    expect(h.notify.toPayoutStaff).toHaveBeenCalled();
    await expect(h.svc.process(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.gateway.transfer).toHaveBeenCalledTimes(1);
  });
});

describe('WalletPayoutService.approve lock (M7)', () => {
  it('stale approve cannot overwrite a REJECTED payout (reject committed after the unlocked read)', async () => {
    const h = harness({ status: PayoutRequestStatus.PENDING });
    // approve() reads PENDING outside the lock...
    const stale = h.payouts.findOne.getMockImplementation()!;
    h.payouts.findOne.mockImplementationOnce(async () => {
      const snap = await stale();
      // ...then reject wins the race and commits before approve takes the lock
      await h.svc.reject(admin, 'p1', 'no');
      return snap;
    });
    await expect(h.svc.approve(admin, 'p1')).rejects.toBeInstanceOf(
      MlmUserPayoutInvalidStatusException,
    );
    expect(h.db.status).toBe(PayoutRequestStatus.REJECTED);
    expect(h.ledger.releaseFrozen).toHaveBeenCalledTimes(1);
  });

  it('approve then process happy path reaches COMPLETED', async () => {
    const h = harness({ status: PayoutRequestStatus.PENDING, userId: 'buyer' });
    await h.svc.approve(admin, 'p1');
    expect(h.db.status).toBe(PayoutRequestStatus.APPROVED);
    await h.svc.process(admin, 'p1');
    expect(h.db.status).toBe(PayoutRequestStatus.COMPLETED);
  });
});
