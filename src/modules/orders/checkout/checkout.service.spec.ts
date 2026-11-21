import { OrderStatus } from '../../../common/constants/order-status';
import { ProductStatus } from '../../../common/constants/product-status';
import { PermissionScope } from '../../../common/constants/permissions';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  ForbiddenActionException,
  OrderMultiShopException,
  OrderOwnShopForbiddenException,
  ProductNotActiveException,
  RegionInvalidException,
  ShopBankInfoRequiredException,
  UserNotFoundException,
  VariantNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { ErrorCode } from '../../../common/errors/error-codes';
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
  const orderNotify = {
    toUser: jest.fn(),
    toUsers: jest.fn(),
    toShopOwner: jest.fn(),
  };
  const mailService = { send: jest.fn() };
  const rbac = {
    can: jest.fn().mockReturnValue(true),
    getScope: jest.fn().mockReturnValue(PermissionScope.ALL),
  };
  const audit = { info: jest.fn(), error: jest.fn() };
  const fxService = {
    resolveSnapshot: jest.fn().mockResolvedValue({
      displayCurrency: 'TWD',
      fxRate: '1',
      fxAsOf: new Date(),
      displayTotal: '34.99',
    }),
  };

  const regions = {
    assertEnabledLocked: jest.fn(async (code: unknown) => ({ code })),
    assertEnabled: jest.fn(async (code: unknown) => {
      const c = typeof code === 'string' ? code.trim().toUpperCase() : '';
      if (!['TW', 'VN', 'MY', 'SG'].includes(c)) throw new RegionInvalidException(code);
      return { code: c };
    }),
  };

  const warehouseInvRepo = {
    findByWarehouseAndVariant: jest.fn().mockResolvedValue({
      availableStock: 100,
    }),
  };
  const warehouseRepo = {
    findAllByShop: jest.fn().mockResolvedValue([{ id: 'wh-1' }]),
  };

  const service = new CheckoutService(
    dataSource as never,
    orderRepo as never,
    itemRepo as never,
    historyRepo as never,
    variantRepo as never,
    warehouseInvRepo as never,
    warehouseRepo as never,
    productsRepo as never,
    shopsRepo as never,
    usersService as never,
    shippingQuote as never,
    payment as never,
    stock as never,
    orderNotify as never,
    mailService as never,
    rbac as never,
    audit as never,
    fxService as never,
    regions as never,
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
    rbac.getScope.mockReturnValue(PermissionScope.ALL);
    shippingQuote.quote.mockResolvedValue({ fee: '5.00' });
    shopsRepo.findById.mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1', status: 'APPROVED', isSuspended: false });
    usersService.findById.mockResolvedValue({
      id: 'buyer-1',
      shopId: null,
      status: UserStatus.ACTIVE,
      email: 'buyer@example.com',
      regionCode: 'TW',
    });
    productsRepo.findById.mockResolvedValue({
      id: 'prod-1',
      title: 'Mouse',
      status: ProductStatus.ACTIVE,
      images: ['https://cdn.example.com/product-mouse.webp'],
    });
    orderRepo.insert.mockResolvedValue({
      id: 'order-1',
      code: 'ORD-1',
      buyerId: 'buyer-1',
      shopId: 'shop-1',
      status: OrderStatus.PAID,
      subtotal: '29.99',
      shippingFee: '5.00',
      total: '34.99',
      currency: 'TWD',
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
      status: 'APPROVED',
      isSuspended: false,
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
        images: ['https://cdn.example.com/mouse.webp'],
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
      [{ variantId: 'v1', warehouseId: 'wh-1', quantity: 2 }],
      expect.anything(),
    );
    expect(orderRepo.insert).toHaveBeenCalled();
    expect(itemRepo.insertMany).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          sku: 'MOUSE-001',
          titleSnapshot: 'Mouse',
          imageSnapshot: 'https://cdn.example.com/mouse.webp',
          quantity: 2,
        }),
      ],
      expect.anything(),
    );
    expect(result.data.shopId).toBe('shop-1');
    expect(result.message).toMatch(/placed/i);
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'New order',
      expect.stringContaining('ORD-1'),
      'ORDER_NEW',
      expect.objectContaining({ orderId: expect.any(String), shopId: 'shop-1' }),
      { skipUserId: 'buyer-1' },
    );
  });

  it('quotes shipping without creating an order', async () => {
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'prod-1',
        sku: 'MOUSE-001',
        sellingPrice: '29.99',
      },
    ]);

    const result = await service.quoteShipping('buyer-1', [UserRole.BUYER], {
      items: [{ variantId: 'v1', quantity: 2 }],
      shippingAddress: address,
    });

    expect(shippingQuote.quote).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: 'shop-1',
        itemCount: 2,
        shippingAddress: expect.objectContaining({ city: 'HCM' }),
      }),
    );
    expect(result.data).toEqual({
      shopId: 'shop-1',
      itemCount: 2,
      shippingFee: 5,
      currency: 'TWD',
    });
    expect(stock.reserve).not.toHaveBeenCalled();
    expect(orderRepo.insert).not.toHaveBeenCalled();
  });

  it('admin checkout places order for target buyer', async () => {
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'prod-1',
        sku: 'MOUSE-001',
        sellingPrice: '29.99',
      },
    ]);
    usersService.findById.mockResolvedValue({
      id: 'buyer-99',
      shopId: null,
      status: UserStatus.ACTIVE,
      email: 'customer@example.com',
      regionCode: 'MY',
    });
    orderRepo.insert.mockResolvedValue({
      id: 'order-1',
      code: 'ORD-1',
      buyerId: 'buyer-99',
      shopId: 'shop-1',
      status: OrderStatus.PAID,
      subtotal: '29.99',
      shippingFee: '5.00',
      total: '34.99',
      currency: 'TWD',
      paymentMethod: PaymentMethod.MOCK,
      shippingAddress: address,
      note: null,
      cancelReason: null,
      paidAt: new Date(),
      deliveredAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.checkoutAsAdmin(
      'admin-1',
      [UserRole.ADMIN],
      'buyer-99',
      {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      },
    );

    expect(orderRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ buyerId: 'buyer-99', regionCode: 'MY' }),
      expect.anything(),
    );
    expect(historyRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: 'admin-1',
        note: expect.stringMatching(/on behalf/i),
      }),
      expect.anything(),
    );
    expect(result.data.buyerId).toBe('buyer-99');
    expect(orderNotify.toUser).toHaveBeenCalledWith(
      'buyer-99',
      expect.any(String),
      expect.stringContaining('ORD-1'),
      expect.stringMatching(/^ORDER_CREATED_/),
      expect.objectContaining({ shopId: 'shop-1' }),
    );
    expect(orderNotify.toShopOwner).toHaveBeenCalledWith(
      'shop-1',
      'New order',
      expect.stringContaining('ORD-1'),
      'ORDER_NEW',
      expect.objectContaining({ orderId: expect.any(String), shopId: 'shop-1' }),
      { skipUserId: 'buyer-99' },
    );
    expect(mailService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        template: 'ORDER_PLACED_BY_ADMIN',
        to: 'customer@example.com',
      }),
    );
  });

  it('admin checkout rejects when CREATE_ORDER is not ALL', async () => {
    rbac.getScope.mockReturnValue(PermissionScope.SELF);

    await expect(
      service.checkoutAsAdmin('buyer-1', [UserRole.BUYER], 'buyer-99', {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('admin checkout rejects missing buyer', async () => {
    usersService.findById.mockResolvedValue(null);

    await expect(
      service.checkoutAsAdmin('admin-1', [UserRole.ADMIN], 'missing', {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(UserNotFoundException);
  });

  it('C4: an unclaimed sub-account (PENDING_ACTIVATION) cannot be checked out for, not even by an admin', async () => {
    usersService.findById.mockResolvedValue({ id: 'buyer-99', status: UserStatus.PENDING_ACTIVATION, roles: [UserRole.BUYER] });

    await expect(
      service.checkoutAsAdmin('admin-1', [UserRole.ADMIN], 'buyer-99', {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.MOCK,
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('OFF_PLATFORM rejects checkout when shop has no bankInfo', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      status: 'APPROVED',
      isSuspended: false,
      bankInfo: null,
    });
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'prod-1',
        sku: 'MOUSE-001',
        sellingPrice: '29.99',
      },
    ]);

    await expect(
      service.checkout('buyer-1', [UserRole.BUYER], {
        items: [{ variantId: 'v1', quantity: 1 }],
        shippingAddress: address,
        paymentMethod: PaymentMethod.OFF_PLATFORM,
      }),
    ).rejects.toBeInstanceOf(ShopBankInfoRequiredException);
    expect(orderRepo.insert).not.toHaveBeenCalled();
  });

  it('OFF_PLATFORM places PENDING order with total = subtotal + shipping', async () => {
    shopsRepo.findById.mockResolvedValue({
      id: 'shop-1',
      ownerId: 'owner-1',
      status: 'APPROVED',
      isSuspended: false,
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '0123456789',
        accountName: 'SHOP OWNER',
      },
    });
    payment.resolveInitialStatus.mockReturnValue({
      status: OrderStatus.PENDING,
      paidAt: null,
    });
    variantRepo.findByIds.mockResolvedValue([
      {
        id: 'v1',
        shopId: 'shop-1',
        productId: 'prod-1',
        sku: 'MOUSE-001',
        sellingPrice: '1000.00',
      },
    ]);
    orderRepo.insert.mockResolvedValue({
      id: 'order-off',
      code: 'ORD-OFF',
      buyerId: 'buyer-1',
      shopId: 'shop-1',
      status: OrderStatus.PENDING,
      subtotal: '2000.00',
      shippingFee: '5.00',
      total: '2005.00',
      currency: 'TWD',
      paymentMethod: PaymentMethod.OFF_PLATFORM,
      shippingAddress: address,
      note: null,
      cancelReason: null,
      paidAt: null,
      deliveredAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.checkout('buyer-1', [UserRole.BUYER], {
      items: [{ variantId: 'v1', quantity: 2 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.OFF_PLATFORM,
    });

    expect(payment.resolveInitialStatus).toHaveBeenCalledWith(
      PaymentMethod.OFF_PLATFORM,
    );
    expect(orderRepo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        status: OrderStatus.PENDING,
        subtotal: '2000.00',
        shippingFee: '5.00',
        total: '2005.00',
        paidAt: null,
      }),
      expect.anything(),
    );
  });
  describe('P1: product status', () => {
    const checkoutInput = {
      items: [{ variantId: 'v1', quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
    };
    beforeEach(() => {
      variantRepo.findByIds.mockResolvedValue([
        {
          id: 'v1',
          shopId: 'shop-1',
          productId: 'prod-1',
          sku: 'MOUSE-001',
          sellingPrice: '29.99',
          images: [],
        },
      ]);
    });

    it.each([
      ProductStatus.HIDDEN,
      ProductStatus.REJECTED,
      ProductStatus.PENDING,
    ])('rejects a %s product before reserving stock', async (status) => {
      productsRepo.findById.mockResolvedValue({
        id: 'prod-1',
        title: 'Mouse',
        status,
        images: [],
      });
      await expect(
        service.checkout('buyer-1', [UserRole.BUYER], checkoutInput),
      ).rejects.toBeInstanceOf(ProductNotActiveException);
      expect(stock.reserve).not.toHaveBeenCalled();
      expect(orderRepo.insert).not.toHaveBeenCalled();
    });

    it('rejects a variant whose product row is missing', async () => {
      productsRepo.findById.mockResolvedValue(null);
      await expect(
        service.checkout('buyer-1', [UserRole.BUYER], checkoutInput),
      ).rejects.toBeInstanceOf(ProductNotActiveException);
    });

    it('still accepts an ACTIVE product', async () => {
      await service.checkout('buyer-1', [UserRole.BUYER], checkoutInput);
      expect(orderRepo.insert).toHaveBeenCalled();
    });
  });

  describe('M12: order code collision retry', () => {
    const checkoutInput = {
      items: [{ variantId: 'v1', quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
    };
    const collision = () =>
      Object.assign(new Error('duplicate key'), {
        driverError: {
          code: '23505',
          table: 'orders',
          constraint: 'uq_orders_code',
          detail: 'Key (code)=(ORD-X) already exists.',
        },
      });
    beforeEach(() => {
      variantRepo.findByIds.mockResolvedValue([
        {
          id: 'v1',
          shopId: 'shop-1',
          productId: 'prod-1',
          sku: 'MOUSE-001',
          sellingPrice: '29.99',
          images: [],
        },
      ]);
    });

    it('retries the whole transaction with a new code on a code collision', async () => {
      const created = {
        id: 'order-1',
        code: 'ORD-1',
        buyerId: 'buyer-1',
        shopId: 'shop-1',
        status: OrderStatus.PAID,
        total: '34.99',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      orderRepo.insert
        .mockRejectedValueOnce(collision())
        .mockResolvedValueOnce(created);
      await service.checkout('buyer-1', [UserRole.BUYER], checkoutInput);
      expect(orderRepo.insert).toHaveBeenCalledTimes(2);
      expect(stock.reserve).toHaveBeenCalledTimes(2);
      const codes = orderRepo.insert.mock.calls.map((c) => c[0].code);
      expect(codes[0]).toMatch(/^ORD-\d{8}-[0-9A-F]{8}$/);
      // CO01: the retry must draw a fresh code, not reuse the colliding one
      expect(codes[1]).toMatch(/^ORD-\d{8}-[0-9A-F]{8}$/);
      expect(codes[1]).not.toBe(codes[0]);
    });

    it('gives up after 3 attempts and rethrows', async () => {
      orderRepo.insert.mockRejectedValue(collision());
      await expect(
        service.checkout('buyer-1', [UserRole.BUYER], checkoutInput),
      ).rejects.toThrow('duplicate key');
      expect(orderRepo.insert).toHaveBeenCalledTimes(3);
    });

    it('does not retry other errors', async () => {
      orderRepo.insert.mockRejectedValue(new Error('boom'));
      await expect(
        service.checkout('buyer-1', [UserRole.BUYER], checkoutInput),
      ).rejects.toThrow('boom');
      expect(orderRepo.insert).toHaveBeenCalledTimes(1);
    });
  });

  describe('C3a: the region the order is stamped with (INV-G8)', () => {
    const variant = { id: 'v1', shopId: 'shop-1', productId: 'prod-1', sku: 'MOUSE-001', sellingPrice: '29.99' };
    const input = (extra: object = {}) => ({
      items: [{ variantId: 'v1', quantity: 1 }],
      shippingAddress: address,
      paymentMethod: PaymentMethod.MOCK,
      ...extra,
    });
    const placed = () => orderRepo.insert.mock.calls[0][0] as { regionCode: string; buyerId: string };
    const setBuyer = (regionCode: string, id = 'buyer-1') =>
      usersService.findById.mockResolvedValue({ id, shopId: null, status: UserStatus.ACTIVE, email: 'b@example.com', regionCode });

    beforeEach(() => {
      variantRepo.findByIds.mockResolvedValue([variant]);
    });

    it('no regionCode in the request: the buyer\'s chosen region', async () => {
      setBuyer('SG');
      await service.checkout('buyer-1', [UserRole.BUYER], input());
      expect(placed().regionCode).toBe('SG');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'order.checkout', meta: expect.objectContaining({ regionCode: 'SG' }) }),
      );
    });

    it('regionCode in the request wins over the buyer\'s region, any case', async () => {
      setBuyer('SG');
      await service.checkout('buyer-1', [UserRole.BUYER], input({ regionCode: 'vn' }));
      expect(placed().regionCode).toBe('VN');
    });

    it('admin on behalf, no regionCode: the BUYER\'s region (not the admin\'s)', async () => {
      setBuyer('MY', 'buyer-99');
      await service.checkoutAsAdmin('admin-1', [UserRole.ADMIN], 'buyer-99', input());
      expect(placed()).toMatchObject({ buyerId: 'buyer-99', regionCode: 'MY' });
    });

    it('admin on behalf with a regionCode: that region', async () => {
      setBuyer('MY', 'buyer-99');
      await service.checkoutAsAdmin('admin-1', [UserRole.ADMIN], 'buyer-99', input({ regionCode: 'TW' }));
      expect(placed().regionCode).toBe('TW');
    });

    it.each(['US', 'us', '', 'XX'])('regionCode %p: 400 REGION_INVALID before any stock is reserved or order written', async (bad) => {
      setBuyer('TW');
      await expect(service.checkout('buyer-1', [UserRole.BUYER], input({ regionCode: bad }))).rejects.toMatchObject({
        code: ErrorCode.REGION_INVALID,
      });
      expect(stock.reserve).not.toHaveBeenCalled();
      expect(orderRepo.insert).not.toHaveBeenCalled();
    });

    it('no regionCode and the buyer\'s own region is no longer enabled: 400 REGION_INVALID, nothing written', async () => {
      setBuyer('XX');
      await expect(service.checkout('buyer-1', [UserRole.BUYER], input())).rejects.toBeInstanceOf(RegionInvalidException);
      expect(stock.reserve).not.toHaveBeenCalled();
      expect(orderRepo.insert).not.toHaveBeenCalled();
    });
  });
});
