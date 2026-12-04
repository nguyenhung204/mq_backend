import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MlmUserPayoutInvalidStatusException } from '../../common/errors/domain.exceptions';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  PAY_FAILED_PUBLIC_REASON,
  UNRECONCILED_PUBLIC_REASON,
  WalletPayoutService,
} from './wallet-payout.service';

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
    // owner-visible reason is generic; the gateway text stays in audit/staff notice
    expect(h.db.rejectionReason).toBe(PAY_FAILED_PUBLIC_REASON);
    // R36: pin the user-facing wording (funds returned), not just the constant
    expect(PAY_FAILED_PUBLIC_REASON).toBe(
      'The bank transfer could not be completed. Your points were returned to your available balance.',
    );
    expect(h.db.rejectionReason).not.toMatch(/bank down/);
    expect(h.audit.error).toHaveBeenCalledWith(expect.objectContaining({ reason: 'bank down' }));
    expect(h.notify.toPayoutStaff).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('bank down'),
      expect.anything(),
      expect.anything(),
    );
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
    // SEC-P2-06: the owner-visible reason carries no internal error text
    expect(h.db.rejectionReason).toBe(UNRECONCILED_PUBLIC_REASON);
    expect(h.db.rejectionReason).not.toMatch(/frozen/);
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ reason: expect.stringContaining('frozen < amount') }),
    );
  });
});

describe('WP10: settle re-checks PROCESSING under lock', () => {
  it('a row that left PROCESSING while the gateway ran is not completed', async () => {
    const h = harness();
    h.gateway.transfer.mockImplementationOnce(async () => {
      h.db.status = PayoutRequestStatus.REJECTED; // someone else resolved it meanwhile
      return { success: true as const, gatewayRef: 'REF-9' };
    });
    await h.svc.process(admin, 'p1').catch(() => undefined);
    expect(h.ledger.completeFrozen).not.toHaveBeenCalled();
    expect(h.db.status).not.toBe(PayoutRequestStatus.COMPLETED);
  });
});

describe('WP16: approve vs reject on one PENDING row (lock-mode aware fake)', () => {
  const approverB: AuthUser = { ...admin, id: 'adm2', email: 'adm2@x.io' };

  it('exactly one wins; REJECTED releases funds once, APPROVED releases none', async () => {
    for (let i = 0; i < 5; i++) {
      const h = harness({ status: PayoutRequestStatus.PENDING });
      const [a, r] = await Promise.allSettled([
        h.svc.approve(admin, 'p1'),
        h.svc.reject(approverB, 'p1', 'no'),
      ]);
      expect([a.status, r.status].sort()).toEqual(['fulfilled', 'rejected']);
      const rejectedWon = r.status === 'fulfilled';
      expect(h.db.status).toBe(
        rejectedWon ? PayoutRequestStatus.REJECTED : PayoutRequestStatus.APPROVED,
      );
      expect(h.ledger.releaseFrozen).toHaveBeenCalledTimes(rejectedWon ? 1 : 0);
    }
  });

  it('two concurrent rejects release the funds once', async () => {
    const h = harness({ status: PayoutRequestStatus.PENDING });
    const res = await Promise.allSettled([
      h.svc.reject(admin, 'p1', 'x'),
      h.svc.reject(approverB, 'p1', 'y'),
    ]);
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(h.ledger.releaseFrozen).toHaveBeenCalledTimes(1);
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

describe('WalletPayoutService.process notifications after commit (F-R2-4)', () => {
  it.each([
    ['success', { success: true as const, gatewayRef: 'REF-1' }, PayoutRequestStatus.COMPLETED],
    ['gateway failure', { success: false as const, error: 'declined' }, PayoutRequestStatus.PAY_FAILED],
  ])('a notification failure on %s does not turn the committed payout into an error', async (_n, gw, status) => {
    const h = harness({ status: PayoutRequestStatus.APPROVED });
    h.gateway.transfer.mockResolvedValue(gw as never);
    h.notify.toUser.mockRejectedValue(new Error('smtp down'));
    h.notify.toPayoutStaff.mockRejectedValue(new Error('smtp down'));
    const res = await h.svc.process(admin, 'p1');
    expect(res.data.status).toBe(status);
    expect(h.db.status).toBe(status);
    expect(h.audit.error).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.wallet.payout.process_notify', reason: 'smtp down' }),
    );
  });
});
