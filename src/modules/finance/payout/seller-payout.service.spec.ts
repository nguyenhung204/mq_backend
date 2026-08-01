import { PayoutStatus } from '../../../common/constants/payout-status';
import { SettlementStatus } from '../../../common/constants/settlement-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { PayoutNoSettlementsException, PayoutShopNoBankInfoException } from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { SellerSettlementRepository } from '../../orders/settlements/seller-settlement.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import { FinanceConfigService } from '../config/finance-config.service';
import { PayoutGatewayStub } from './payout-gateway.stub';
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
  const gateway = { transfer: jest.fn() };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const orders = { find: jest.fn() };
  const notifications = { create: jest.fn() };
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
    gateway as unknown as PayoutGatewayStub,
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

  beforeEach(() => jest.clearAllMocks());

  it('throws when no settlements in period', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      bankInfo: { bankName: 'VCB', accountNumber: '123', accountName: 'A' },
    });
    settlementRepo.findPendingReconcileForShopInPeriod.mockResolvedValue([]);
    await expect(
      service.create(accountant, {
        shopId: 'shop-1',
        periodStart: '2026-07-01T00:00:00.000Z',
        periodEnd: '2026-07-31T23:59:59.000Z',
      }),
    ).rejects.toBeInstanceOf(PayoutNoSettlementsException);
  });

  it('creates payout and marks settlements INCLUDED_IN_PAYOUT', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      bankInfo: { bankName: 'VCB', accountNumber: '123', accountName: 'A' },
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

    const result = await service.create(accountant, {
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

  it('rejects payout when shop has no bank info', async () => {
    shopsRepo.findById.mockResolvedValue({ id: 'shop-1', bankInfo: null });
    await expect(
      service.create(accountant, {
        shopId: 'shop-1',
        periodStart: '2026-07-01T00:00:00.000Z',
        periodEnd: '2026-07-31T23:59:59.000Z',
      }),
    ).rejects.toBeInstanceOf(PayoutShopNoBankInfoException);
  });
});
