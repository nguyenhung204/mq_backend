import { PayoutStatus } from '../../../common/constants/payout-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { PayoutNoSettlementsException, PayoutNotFoundException, ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { SellerSettlementRepository } from '../../orders/settlements/seller-settlement.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import { FinanceConfigService } from '../config/finance-config.service';
import { SellerPayoutRepository } from './seller-payout.repository';
import { SellerPayoutService } from './seller-payout.service';

describe('SellerPayoutService', () => {
  const payoutRepo = {
    insertWithItems: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    listItems: jest.fn(),
    save: jest.fn(),
    approvePending: jest.fn(),
    rejectPending: jest.fn(),
  };
  const settlementRepo = {
    findPendingReconcileForShopInPeriod: jest.fn(),
    updateStatusByIds: jest.fn(),
  };
  const financeConfig = {
    requireActive: jest.fn(),
  };
  const shopsRepo = { findById: jest.fn(), findByOwnerId: jest.fn() };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const orders = { find: jest.fn() };
  const notifications = { dispatch: jest.fn() };
  const mailService = { send: jest.fn() };
  const usersService = {
    findByIdOrFail: jest.fn().mockResolvedValue({
      id: 'owner-1',
      email: 'seller@example.com',
    }),
    resolveStaffBoundShopId: jest.fn().mockResolvedValue(null), // N1: platform staff / admin: no shop limit
  };

  const service = new SellerPayoutService(
    payoutRepo as unknown as SellerPayoutRepository,
    settlementRepo as unknown as SellerSettlementRepository,
    financeConfig as unknown as FinanceConfigService,
    shopsRepo as unknown as ShopsRepository,
    audit as unknown as AuditLogger,
    notifications as never,
    mailService as never,
    usersService as never,
    orders as never,
  );

  const accountant: AuthUser = {
    id: 'acc-1',
    email: 'a@example.com',
    roles: [UserRole.ACCOUNTANT],
    status: UserStatus.ACTIVE,
  };

  const superAdmin: AuthUser = {
    id: 'sa-1',
    email: 'sa@example.com',
    roles: [UserRole.SUPER_ADMIN],
    status: UserStatus.ACTIVE,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    // Atomic repo transitions echo the (locked) slip with the new status.
    payoutRepo.approvePending.mockImplementation(async (id: string, actorId: string) => ({
      ...(await payoutRepo.findById(id)),
      status: PayoutStatus.COMPLETED,
      approvedByUserId: actorId,
      completedAt: new Date(),
      gatewayRef: null,
    }));
    payoutRepo.rejectPending.mockImplementation(
      async (id: string, actorId: string, reason: string) => ({
        payout: {
          ...(await payoutRepo.findById(id)),
          status: PayoutStatus.REJECTED,
          rejectionReason: reason,
          approvedByUserId: actorId,
        },
        settlementIds: ['set-1'],
      }),
    );
  });

  it('forbids Accountant from creating a shop reconciliation slip', async () => {
    await expect(
      service.create(accountant, {
        shopId: 'shop-1',
        periodStart: '2026-07-01T00:00:00.000Z',
        periodEnd: '2026-07-31T23:59:59.000Z',
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    expect(shopsRepo.findById).not.toHaveBeenCalled();
  });

  it('throws when no settlements in period', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '1234567890',
        accountName: 'SHOP OWNER',
      },
    });
    settlementRepo.findPendingReconcileForShopInPeriod.mockResolvedValue([]);
    await expect(
      service.create(superAdmin, {
        shopId: 'shop-1',
        periodStart: '2026-07-01T00:00:00.000Z',
        periodEnd: '2026-07-31T23:59:59.000Z',
      }),
    ).rejects.toBeInstanceOf(PayoutNoSettlementsException);
  });

  it('creates payout and marks settlements INCLUDED_IN_PAYOUT', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '1234567890',
        accountName: 'SHOP OWNER',
      },
    });
    financeConfig.requireActive.mockResolvedValue({
      platformFeePercent: '10',
    });
    settlementRepo.findPendingReconcileForShopInPeriod.mockResolvedValue([
      {
        id: 'set-1',
        orderId: 'ord-1',
        amount: '100.00',
        currency: 'TWD',
      },
    ]);
    orders.find.mockResolvedValue([{ id: 'ord-1', shippingFee: '5.00' }]);
    payoutRepo.insertWithItems.mockResolvedValue({
      id: 'pay-1',
      shopId: 'shop-1',
      periodStart: new Date('2026-07-01'),
      periodEnd: new Date('2026-07-31'),
      grossRevenue: '100.00',
      platformFee: '10.00',
      shippingFee: '5.00',
      netAmount: '85.00',
      currency: 'TWD',
      status: PayoutStatus.PENDING,
      rejectionReason: null,
      createdByUserId: accountant.id,
      approvedByUserId: null,
      completedAt: null,
      gatewayRef: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    payoutRepo.listItems.mockResolvedValue([]);

    const result = await service.create(superAdmin, {
      shopId: 'shop-1',
      periodStart: '2026-07-01T00:00:00.000Z',
      periodEnd: '2026-07-31T23:59:59.000Z',
    });

    expect(result.data.netAmount).toBe('85.00');
    // settlements flip to INCLUDED_IN_PAYOUT inside the repo transaction (M8)
    expect(payoutRepo.insertWithItems).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [{ settlementId: 'set-1', orderId: 'ord-1', amount: '100.00' }],
      }),
    );
    expect(settlementRepo.updateStatusByIds).not.toHaveBeenCalled();
  });

  it('computes multi-settlement fee books: gross − fee% − shipping', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '1234567890',
        accountName: 'SHOP OWNER',
      },
    });
    financeConfig.requireActive.mockResolvedValue({
      platformFeePercent: '5',
    });
    settlementRepo.findPendingReconcileForShopInPeriod.mockResolvedValue([
      { id: 'set-1', orderId: 'ord-1', amount: '1000.00', currency: 'TWD' },
      { id: 'set-2', orderId: 'ord-2', amount: '500.00', currency: 'TWD' },
    ]);
    orders.find.mockResolvedValue([
      { id: 'ord-1', shippingFee: '50.00' },
      { id: 'ord-2', shippingFee: '30.00' },
    ]);
    payoutRepo.insertWithItems.mockImplementation(async (payload: {
      grossRevenue: string;
      platformFee: string;
      shippingFee: string;
      netAmount: string;
    }) => ({
      id: 'pay-2',
      shopId: 'shop-1',
      ...payload,
      currency: 'TWD',
      status: PayoutStatus.PENDING,
      rejectionReason: null,
      createdByUserId: accountant.id,
      approvedByUserId: null,
      completedAt: null,
      gatewayRef: null,
      periodStart: new Date('2026-07-01'),
      periodEnd: new Date('2026-07-31'),
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    payoutRepo.listItems.mockResolvedValue([]);

    const result = await service.create(superAdmin, {
      shopId: 'shop-1',
      periodStart: '2026-07-01T00:00:00.000Z',
      periodEnd: '2026-07-31T23:59:59.000Z',
    });

    expect(payoutRepo.insertWithItems).toHaveBeenCalledWith(
      expect.objectContaining({
        grossRevenue: '1500.00',
        platformFee: '75.00',
        shippingFee: '80.00',
        netAmount: '1345.00',
      }),
    );
    expect(result.data.netAmount).toBe('1345.00');
  });

  it('clamps net to 0 when fee + shipping exceed gross', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '123',
        accountName: 'OWNER',
      },
    });
    financeConfig.requireActive.mockResolvedValue({
      platformFeePercent: '50',
    });
    settlementRepo.findPendingReconcileForShopInPeriod.mockResolvedValue([
      { id: 'set-1', orderId: 'ord-1', amount: '100.00', currency: 'TWD' },
    ]);
    orders.find.mockResolvedValue([{ id: 'ord-1', shippingFee: '80.00' }]);
    payoutRepo.insertWithItems.mockImplementation(async (payload: {
      netAmount: string;
      platformFee: string;
    }) => ({
      id: 'pay-3',
      shopId: 'shop-1',
      grossRevenue: '100.00',
      shippingFee: '80.00',
      ...payload,
      currency: 'TWD',
      status: PayoutStatus.PENDING,
      rejectionReason: null,
      createdByUserId: accountant.id,
      approvedByUserId: null,
      completedAt: null,
      gatewayRef: null,
      periodStart: new Date('2026-07-01'),
      periodEnd: new Date('2026-07-31'),
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    payoutRepo.listItems.mockResolvedValue([]);

    const result = await service.create(superAdmin, {
      shopId: 'shop-1',
      periodStart: '2026-07-01T00:00:00.000Z',
      periodEnd: '2026-07-31T23:59:59.000Z',
    });

    expect(result.data.netAmount).toBe('0.00');
    expect(payoutRepo.insertWithItems).toHaveBeenCalledWith(
      expect.objectContaining({ platformFee: '50.00', netAmount: '0.00' }),
    );
  });

  // A2/A6: approve/reject is the checker step. ACCOUNTANT/ADMIN (APPROVE scope)
  // may approve what SUPER_ADMIN created; SELLER/BUYER/etc. may not; nobody but
  // SUPER_ADMIN may approve their own slip. (Replaces the old
  // "forbids Accountant from approving" assertion, which encoded the A2 bug.)
  describe('approve/reject authorization and maker-checker', () => {
    const adminUser: AuthUser = {
      id: 'adm-1',
      email: 'adm@example.com',
      roles: [UserRole.ADMIN],
      status: UserStatus.ACTIVE,
    };
    const seller: AuthUser = {
      id: 'sel-1',
      email: 'sel@example.com',
      roles: [UserRole.SELLER],
      status: UserStatus.ACTIVE,
    };
    const pendingBy = (creatorId: string) => ({
      id: 'pay-1',
      shopId: 'shop-1',
      periodStart: new Date('2026-07-01'),
      periodEnd: new Date('2026-07-31'),
      grossRevenue: '100.00',
      platformFee: '10.00',
      shippingFee: '5.00',
      netAmount: '85.00',
      currency: 'TWD',
      status: PayoutStatus.PENDING,
      rejectionReason: null,
      createdByUserId: creatorId,
      approvedByUserId: null,
      completedAt: null,
      gatewayRef: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    beforeEach(() => {
      shopsRepo.findById.mockResolvedValue({
        id: 'shop-1',
        ownerId: 'owner-1',
        bankInfo: { bankName: 'VCB', accountNumber: '1', accountName: 'O' },
      });
      payoutRepo.save.mockImplementation(async (p: unknown) => p);
      payoutRepo.listItems.mockResolvedValue([{ settlementId: 'set-1' }]);
    });

    it.each([
      ['seller', seller],
      ['buyer', { ...seller, roles: [UserRole.BUYER] }],
      ['warehouse', { ...seller, roles: [UserRole.WAREHOUSE] }],
    ])('forbids %s from approving or rejecting', async (_n, actor) => {
      await expect(service.approve(actor, 'pay-1')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(
        service.reject(actor, 'pay-1', 'x'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(payoutRepo.findById).not.toHaveBeenCalled();
    });

    it.each([
      ['ACCOUNTANT', accountant],
      ['ADMIN', adminUser],
    ])('%s can approve a slip created by SUPER_ADMIN', async (_n, actor) => {
      payoutRepo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      const r = await service.approve(actor, 'pay-1');
      expect(r.data.status).toBe(PayoutStatus.COMPLETED);
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.finance.payout.approve',
          meta: expect.objectContaining({ selfApproved: false }),
        }),
      );
    });

    it.each([
      ['ACCOUNTANT', accountant],
      ['ADMIN', adminUser],
    ])('%s cannot approve or reject their own slip', async (_n, actor) => {
      payoutRepo.findById.mockResolvedValue(pendingBy(actor.id));
      await expect(service.approve(actor, 'pay-1')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(
        service.reject(actor, 'pay-1', 'x'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(payoutRepo.save).not.toHaveBeenCalled();
      expect(settlementRepo.updateStatusByIds).not.toHaveBeenCalled();
    });

    it('SUPER_ADMIN may approve and reject its own slip; both are audited selfApproved=true', async () => {
      payoutRepo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      await service.approve(superAdmin, 'pay-1');
      expect(audit.info).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'admin.finance.payout.approve',
          meta: expect.objectContaining({ selfApproved: true }),
        }),
      );
      payoutRepo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      await service.reject(superAdmin, 'pay-1', 'typo');
      expect(audit.info).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: 'admin.finance.payout.reject',
          meta: expect.objectContaining({ selfApproved: true }),
        }),
      );
    });
  });

  // A1: SELLER (SHOP scope) reads only its own shop's slips.
  describe('shop-scoped reads (A1)', () => {
    const seller: AuthUser = {
      id: 'sel-1',
      email: 'sel@example.com',
      roles: [UserRole.SELLER],
      status: UserStatus.ACTIVE,
    };
    beforeEach(() => {
      shopsRepo.findByOwnerId.mockResolvedValue({ id: 'shop-own' });
      payoutRepo.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
      payoutRepo.listItems.mockResolvedValue([]);
    });

    it('list forces the seller own shopId, overriding a requested foreign shopId', async () => {
      await service.list(seller, { page: 1, pageSize: 20, shopId: 'shop-other' });
      expect(payoutRepo.list).toHaveBeenCalledWith(
        expect.objectContaining({ shopId: 'shop-own' }),
      );
    });

    it('accountant list is unrestricted', async () => {
      await service.list(accountant, { page: 1, pageSize: 20 });
      expect(payoutRepo.list).toHaveBeenCalledWith({ page: 1, pageSize: 20 });
      expect(shopsRepo.findByOwnerId).not.toHaveBeenCalled();
    });

    describe('N1: accountant bound to a shop', () => {
      const slip = (shopId: string) => ({
        id: 'pay-9', shopId, status: PayoutStatus.PENDING, createdByUserId: 'someone-else', periodStart: new Date('2026-07-01'), periodEnd: new Date('2026-07-31'),
        grossRevenue: '100.00', platformFee: '10.00', shippingFee: '5.00', netAmount: '85.00', currency: 'TWD', rejectionReason: null,
        approvedByUserId: null, completedAt: null, gatewayRef: null, createdAt: new Date(), updatedAt: new Date(),
      });
      beforeEach(() => usersService.resolveStaffBoundShopId.mockResolvedValue('shop-own'));
      afterEach(() => usersService.resolveStaffBoundShopId.mockResolvedValue(null));

      it('list is forced to the bound shop, overriding a requested foreign shopId', async () => {
        await service.list(accountant, { page: 1, pageSize: 20, shopId: 'shop-other' });
        expect(payoutRepo.list).toHaveBeenCalledWith(expect.objectContaining({ shopId: 'shop-own' }));
      });

      it('detail, approve and reject of another shop slip are not found and change nothing', async () => {
        payoutRepo.findById.mockResolvedValue(slip('shop-other'));
        await expect(service.get(accountant, 'pay-9')).rejects.toBeInstanceOf(PayoutNotFoundException);
        await expect(service.approve(accountant, 'pay-9')).rejects.toBeInstanceOf(PayoutNotFoundException);
        await expect(service.reject(accountant, 'pay-9', 'no')).rejects.toBeInstanceOf(PayoutNotFoundException);
        expect(payoutRepo.approvePending).not.toHaveBeenCalled();
        expect(payoutRepo.rejectPending).not.toHaveBeenCalled();
      });

      it('approve and reject of the own shop slip are served', async () => {
        payoutRepo.findById.mockResolvedValue(slip('shop-own'));
        shopsRepo.findById.mockResolvedValue({ id: 'shop-own', ownerId: 'owner-1' });
        await expect(service.approve(accountant, 'pay-9')).resolves.toBeDefined();
        await expect(service.reject(accountant, 'pay-9', 'no')).resolves.toBeDefined();
      });
    });

    it('detail of another shop slip is not found for the seller', async () => {
      payoutRepo.findById.mockResolvedValue({
        id: 'pay-9',
        shopId: 'shop-other',
      });
      await expect(service.get(seller, 'pay-9')).rejects.toBeInstanceOf(
        PayoutNotFoundException,
      );
    });

    it('F06: roles with no PAYOUT_SELLER grant are forbidden on list and get (no fall-through)', async () => {
      const buyer: AuthUser = { ...seller, roles: [UserRole.BUYER] };
      await expect(
        service.list(buyer, { page: 1, pageSize: 20 }),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      await expect(service.get(buyer, 'pay-1')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      expect(payoutRepo.list).not.toHaveBeenCalled();
      expect(payoutRepo.findById).not.toHaveBeenCalled();
    });

    it('seller without a shop is forbidden', async () => {
      shopsRepo.findByOwnerId.mockResolvedValue(null);
      await expect(
        service.list(seller, { page: 1, pageSize: 20 }),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
    });
  });

  it('approve records COMPLETED without wallet credit and marks settlements PAID_OUT', async () => {
    const pending = {
      id: 'pay-1',
      shopId: 'shop-1',
      periodStart: new Date('2026-07-01'),
      periodEnd: new Date('2026-07-31'),
      grossRevenue: '100.00',
      platformFee: '10.00',
      shippingFee: '5.00',
      netAmount: '85.00',
      currency: 'TWD',
      status: PayoutStatus.PENDING,
      rejectionReason: null,
      createdByUserId: accountant.id,
      approvedByUserId: null,
      completedAt: null,
      gatewayRef: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    payoutRepo.findById.mockResolvedValue(pending);
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '123',
        accountName: 'OWNER',
      },
    });
    payoutRepo.save.mockImplementation(async (p: typeof pending) => p);
    payoutRepo.listItems.mockResolvedValue([
      { settlementId: 'set-1' },
      { settlementId: 'set-2' },
    ]);

    const result = await service.approve(superAdmin, 'pay-1');

    expect(result.data.status).toBe(PayoutStatus.COMPLETED);
    expect(payoutRepo.approvePending).toHaveBeenCalledWith('pay-1', superAdmin.id);
    expect(result.data.approvedByUserId).toBe(superAdmin.id);
    expect(result.data.gatewayRef).toBeNull();
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.finance.payout.approve',
        meta: expect.objectContaining({
          offPlatform: true,
          noWalletCredit: true,
          netAmount: '85.00',
        }),
      }),
    );
  });
});
