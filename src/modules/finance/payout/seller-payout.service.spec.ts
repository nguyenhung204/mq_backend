import { PayoutStatus } from '../../../common/constants/payout-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { PayoutNoSettlementsException, ForbiddenActionException } from '../../../common/errors/domain.exceptions';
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
  };
  const settlementRepo = {
    findPendingReconcileForShopInPeriod: jest.fn(),
    updateStatusByIds: jest.fn(),
  };
  const financeConfig = {
    requireActive: jest.fn(),
  };
  const shopsRepo = { findById: jest.fn() };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const orders = { find: jest.fn() };
  const notifications = { dispatch: jest.fn() };
  const mailService = { send: jest.fn() };
  const usersService = {
    findByIdOrFail: jest.fn().mockResolvedValue({
      id: 'owner-1',
      email: 'seller@example.com',
    }),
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

  beforeEach(() => jest.clearAllMocks());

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
    expect(settlementRepo.updateStatusByIds).toHaveBeenCalledWith(
      ['set-1'],
      SettlementStatus.INCLUDED_IN_PAYOUT,
    );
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

  it('forbids Accountant from approving a shop reconciliation slip', async () => {
    await expect(service.approve(accountant, 'pay-1')).rejects.toBeInstanceOf(
      ForbiddenActionException,
    );
    expect(payoutRepo.findById).not.toHaveBeenCalled();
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
    expect(payoutRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({
        status: PayoutStatus.COMPLETED,
        approvedByUserId: superAdmin.id,
        gatewayRef: null,
      }),
    );
    expect(settlementRepo.updateStatusByIds).toHaveBeenCalledWith(
      ['set-1', 'set-2'],
      SettlementStatus.PAID_OUT,
    );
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
