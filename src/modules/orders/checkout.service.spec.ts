import { OrderStatus } from '../../common/constants/order-status';
import { PaymentMethod } from '../../common/constants/payment-method';
import { UserRole } from '../../common/constants/user-role';
import {
  OrderMultiShopException,
  OrderOwnShopForbiddenException,
  VariantNotFoundException,
} from '../../common/errors/domain.exceptions';
import { CheckoutService } from './checkout.service';

describe('CheckoutService', () => {
  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) =>
      fn({}),
    ),
  };
  const orderRepo = {
    insert: jest.fn(),
  };
  const itemRepo = {
    insertMany: jest.fn(),
    findByOrderId: jest.fn(),
  };
  const historyRepo = { insert: jest.fn() };
  const variantRepo = { findByIds: jest.fn() };
  const productsRepo = { findById: jest.fn() };
  const shopsRepo = { findById: jest.fn() };
  const usersService = { findById: jest.fn() };
  const shippingQuote = { quote: jest.fn() };
  const payment = {
    resolveInitialStatus: jest.fn().mockReturnValue({
      status: OrderStatus.PAID,
      paidAt: new Date(),
    }),
  };
  const stock = { reserve: jest.fn() };
  const rbac = { can: jest.fn().mockReturnValue(true) };
  const audit = { info: jest.fn() };

  const service = new CheckoutService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    variantRepo as never,
    productsRepo as never,
    shopsRepo as never,
    usersService as never,
    shippingQuote as never,
    payment as never,
    stock as never,
    rbac as never,
    audit as never,
  );

  const address = {
    fullName: 'Buyer',
    phone: '090',
    line1: '1 St',
    city: 'HCM',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    rbac.can.mockReturnValue(true);
    shippingQuote.quote.mockResolvedValue({ fee: '5.00' });
    shopsRepo.findById.mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1' });
    usersService.findById.mockResolvedValue({ id: 'buyer-1', shopId: null });
    productsRepo.findById.mockResolvedValue({ id: 'prod-1', title: 'Mouse' });
    orderRepo.insert.mockResolvedValue({
      id: 'order-1',
      code: 'ORD-1',
      buyerId: 'buyer-1',
      shopId: 'shop-1',
      status: OrderStatus.PAID,
      subtotal: '29.99',
      shippingFee: '5.00',
      total: '34.99',
      currency: 'USD',
      paymentMethod: PaymentMethod.MOCK,
      shippingAddress: address,
      note: null,
      cancelReason: null,
      paidAt: new Date(),
      deliveredAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    itemRepo.findByOrderId.mockResolvedValue([]);
  });

  it('rejects multi-shop checkout', async () => {
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'p1',
        sku: 'A',
        sellingPrice: '10',
      },
      {
        id: 'v2',
        shopId: 'shop-2',
        productId: 'p2',
        sku: 'B',
        sellingPrice: '10',
      },
    ]);

    await expect(
      service.checkout('buyer-1', [UserRole.BUYER], {
        items: [
          { variantId: 'v1', quantity: 1 },
          { variantId: 'v2', quantity: 1 },
        ],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(OrderMultiShopException);
  });

  it('rejects purchase from own shop (owner)', async () => {
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'p1',
        sku: 'A',
        sellingPrice: '10',
      },
    ]);
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'buyer-1',
    });

    await expect(
      service.checkout('buyer-1', [UserRole.BUYER], {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(OrderOwnShopForbiddenException);
  });

  it('rejects missing variant', async () => {
    variantRepo.findByIds.mockResolvedValue([]);

    await expect(
      service.checkout('buyer-1', [UserRole.BUYER], {
        items: [{ variantId: 'missing', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(VariantNotFoundException);
  });

  it('places order and reserves stock', async () => {
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'prod-1',
        sku: 'MOUSE-001',
        sellingPrice: '29.99',
      },
    ]);

    const result = await service.checkout('buyer-1', [UserRole.BUYER], {
      items: [
        { variantId: 'v1', quantity: 1 },
        { variantId: 'v1', quantity: 1 },
      ],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
    });

    expect(stock.reserve).toHaveBeenCalledWith(
      [{ variantId: 'v1', quantity: 2 }],
      expect.anything(),
    );
    expect(orderRepo.insert).toHaveBeenCalled();
    expect(result.data.shopId).toBe('shop-1');
    expect(result.message).toMatch(/placed/i);
  });
});
