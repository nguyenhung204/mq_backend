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
});
