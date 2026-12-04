import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletPayoutService } from './wallet-payout.service';

describe('WalletPayoutService maker-checker (A2/A6)', () => {
  const payouts = {
    findOne: jest.fn(),
    save: jest.fn(async (p: unknown) => p),
    manager: { transaction: jest.fn() },
  };
  const audit = { info: jest.fn() };
  const notify = {
    toUser: jest.fn().mockResolvedValue(undefined),
    toPayoutStaff: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = { releaseFrozen: jest.fn() };
  const service = new WalletPayoutService(
    payouts as never,
    ledger as never,
    {} as never,
    notify as never,
    audit as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  const user = (id: string, role: UserRole): AuthUser => ({
    id,
    email: `${id}@x.io`,
    roles: [role],
    status: UserStatus.ACTIVE,
  });
  const pending = (userId: string) => ({
    id: 'p1',
    userId,
    amount: '100',
    fiatAmount: '10',
    status: PayoutRequestStatus.PENDING,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    payouts.save.mockImplementation(async (p: unknown) => p);
    // approve() re-reads the row under a pessimistic lock inside a transaction
    payouts.manager.transaction.mockImplementation(
      async (fn: (m: unknown) => unknown) => {
        const row = await payouts.findOne();
        const qb = {
          setLock: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          getOne: jest.fn().mockResolvedValue(row),
        };
        return fn({
          getRepository: () => ({
            createQueryBuilder: () => qb,
            save: async (x: unknown) => x,
          }),
        });
      },
    );
  });

  it.each([UserRole.ACCOUNTANT, UserRole.ADMIN])(
    '%s cannot approve or reject their own withdrawal request',
    async (role) => {
      const actor = user('req-1', role);
      payouts.findOne.mockResolvedValue(pending('req-1'));
      await expect(service.approve(actor, 'p1')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(service.reject(actor, 'p1', 'no')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      expect(payouts.save).not.toHaveBeenCalled();
      expect(payouts.manager.transaction).not.toHaveBeenCalled();
    },
  );

  it.each([UserRole.ACCOUNTANT, UserRole.ADMIN])(
    '%s can approve someone else\'s request (selfApproved=false)',
    async (role) => {
      payouts.findOne.mockResolvedValue(pending('buyer-1'));
      const r = await service.approve(user('chk-1', role), 'p1');
      expect(r.data.status).toBe(PayoutRequestStatus.APPROVED);
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.wallet.payout.approve',
          meta: expect.objectContaining({ selfApproved: false }),
        }),
      );
    },
  );

  it('SUPER_ADMIN may approve its own request and the audit records selfApproved=true', async () => {
    payouts.findOne.mockResolvedValue(pending('sa-1'));
    const r = await service.approve(user('sa-1', UserRole.SUPER_ADMIN), 'p1');
    expect(r.data.status).toBe(PayoutRequestStatus.APPROVED);
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'sa-1',
        meta: expect.objectContaining({ selfApproved: true }),
      }),
    );
  });

  describe('reject audit carries selfApproved (A-wp2)', () => {
    const rejectWith = async (actor: AuthUser, requester: string) => {
      const locked = { ...pending(requester), amount: '100' };
      payouts.findOne.mockResolvedValue(pending(requester));
      const qb = {
        setLock: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        getOne: jest.fn().mockResolvedValue(locked),
      };
      const em = {
        getRepository: () => ({ createQueryBuilder: () => qb, save: jest.fn() }),
      };
      payouts.manager.transaction.mockImplementation(
        async (fn: (m: unknown) => unknown) => fn(em),
      );
      ledger.releaseFrozen.mockResolvedValue(undefined);
      await service.reject(actor, 'p1', 'nope');
    };

    it('SUPER_ADMIN own request: selfApproved=true', async () => {
      await rejectWith(user('sa-1', UserRole.SUPER_ADMIN), 'sa-1');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.wallet.payout.reject',
          meta: expect.objectContaining({ selfApproved: true }),
        }),
      );
    });

    it('someone else request: selfApproved=false', async () => {
      await rejectWith(user('chk-1', UserRole.ACCOUNTANT), 'buyer-1');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.wallet.payout.reject',
          meta: expect.objectContaining({ selfApproved: false }),
        }),
      );
    });
  });
});
