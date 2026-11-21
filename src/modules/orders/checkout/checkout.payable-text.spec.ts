import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { CheckoutService } from './checkout.service';

/** R4: the buyer-facing texts must name the display-currency amount, never the internal TWD total. */
describe('checkout texts use the payable amount (R4)', () => {
  const m = {
    dataSource: { transaction: jest.fn() },
    orderRepo: { insert: jest.fn() },
    itemRepo: { insertMany: jest.fn(), findByOrderId: jest.fn() },
    historyRepo: { insert: jest.fn() },
    variantRepo: { findByIds: jest.fn() },
    warehouseInvRepo: { findByWarehouseAndVariant: jest.fn() },
    warehouseRepo: { findAllByShop: jest.fn() },
    productsRepo: { findById: jest.fn() },
    shopsRepo: { findById: jest.fn() },
    usersService: { findById: jest.fn() },
    shippingQuote: { quote: jest.fn() },
    payment: { resolveInitialStatus: jest.fn() },
    stock: { reserve: jest.fn() },
    orderNotify: { toUser: jest.fn(), toUsers: jest.fn(), toShopOwner: jest.fn() },
    mailService: { send: jest.fn() },
    rbac: { can: jest.fn(), getScope: jest.fn() },
    audit: { info: jest.fn(), error: jest.fn() },
    fxService: { resolveSnapshot: jest.fn() },
  };
  const address = { fullName: 'B', phone: '090', line1: '1 St', city: 'HCM' };

  beforeEach(() => {
    for (const group of Object.values(m)) {
      for (const fn of Object.values(group)) (fn as jest.Mock).mockReset();
    }
    m.dataSource.transaction.mockImplementation(async (fn: (x: unknown) => unknown) => fn({}));
    m.rbac.can.mockReturnValue(true);
    m.rbac.getScope.mockReturnValue(PermissionScope.ALL);
    m.shippingQuote.quote.mockResolvedValue({ fee: '5.00' });
    m.payment.resolveInitialStatus.mockReturnValue({ status: OrderStatus.PENDING, paidAt: null });
    m.shopsRepo.findById.mockResolvedValue({
      id: 'shop-1', ownerId: 'owner-1', status: 'APPROVED', isSuspended: false,
      bankInfo: { bankName: 'VCB', accountNumber: '1', accountName: 'S' },
    });
    m.usersService.findById.mockResolvedValue({ id: 'buyer-9', status: UserStatus.ACTIVE, email: 'b@example.com', regionCode: 'VN' });
    m.productsRepo.findById.mockResolvedValue({ id: 'p1', title: 'Mouse', status: 'ACTIVE', images: ['https://cdn.example.com/a.webp'] });
    m.variantRepo.findByIds.mockResolvedValue([
      { id: 'v1', shopId: 'shop-1', productId: 'p1', sku: 'S', sellingPrice: '1000.00' },
    ]);
    m.warehouseInvRepo.findByWarehouseAndVariant.mockResolvedValue({ availableStock: 100 });
    m.warehouseRepo.findAllByShop.mockResolvedValue([{ id: 'wh-1' }]);
    m.itemRepo.findByOrderId.mockResolvedValue([]);
    m.fxService.resolveSnapshot.mockResolvedValue({
      displayCurrency: 'VND', fxRate: '814.09', fxAsOf: new Date('2026-11-15T00:00:00Z'), displayTotal: '1632090.45',
    });
    m.orderRepo.insert.mockResolvedValue({
      id: 'order-1', code: 'ORD-1', buyerId: 'buyer-9', shopId: 'shop-1', status: OrderStatus.PENDING,
      subtotal: '2000.00', shippingFee: '5.00', total: '2005.00', currency: 'TWD',
      displayCurrency: 'VND', fxRate: '814.09', displayTotal: '1632090.45',
      paymentMethod: PaymentMethod.OFF_PLATFORM, shippingAddress: address,
      createdAt: new Date(), updatedAt: new Date(),
    });
  });

  it('admin-on-behalf order: buyer notification, buyer email and seller notification show VND, not the TWD total', async () => {
    const svc = new CheckoutService(
      m.dataSource as never, m.orderRepo as never, m.itemRepo as never, m.historyRepo as never,
      m.variantRepo as never, m.warehouseInvRepo as never, m.warehouseRepo as never,
      m.productsRepo as never, m.shopsRepo as never, m.usersService as never,
      m.shippingQuote as never, m.payment as never, m.stock as never, m.orderNotify as never,
      m.mailService as never, m.rbac as never, m.audit as never, m.fxService as never,
      { assertEnabled: async (c: string) => ({ code: c }), assertEnabledLocked: async (c: string) => ({ code: c }) } as never,
    );
    await svc.checkoutAsAdmin('admin-1', [UserRole.ADMIN], 'buyer-9', {
      items: [{ variantId: 'v1', quantity: 2 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.OFF_PLATFORM,
      displayCurrency: 'VND',
      fxAsOf: '2026-11-15T00:00:00Z',
    });

    const buyerBody = m.orderNotify.toUser.mock.calls[0][2] as string;
    expect(buyerBody).toContain('1632090.45 VND');
    expect(buyerBody).not.toContain('2005');
    expect(buyerBody).not.toContain('TWD');

    const sellerBody = m.orderNotify.toShopOwner.mock.calls[0][2] as string;
    expect(sellerBody).toContain('1632090.45 VND');
    expect(sellerBody).not.toContain('2005');

    const mail = m.mailService.send.mock.calls[0][0] as { variables: Record<string, string> };
    expect(mail.variables).toMatchObject({ total: '1632090.45', currency: 'VND' });

    // the internal ledger amount is untouched
    expect(m.orderRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ total: '2005.00', currency: 'TWD', displayTotal: '1632090.45', fxRate: '814.09' }),
      expect.anything(),
    );
  });
});
