import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { OrderStatus } from '../../../common/constants/order-status';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { ProductStatus } from '../../../common/constants/product-status';
import { ShopStatus } from '../../../common/constants/shop-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  ForbiddenActionException,
  InsufficientStockException,
  OrderMultiShopException,
  OrderOwnShopForbiddenException,
  ProductNotActiveException,
  ShopBankInfoRequiredException,
  ShopNotEligibleException,
  UserNotFoundException,
  VariantNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { RbacService } from '../../../common/rbac/rbac.service';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { MailService } from '../../../infra/mail/mail.service';
import { VariantRepository } from '../../inventory/variant.repository';
import { WarehouseInventoryRepository } from '../../inventory/warehouse-inventory.repository';
import { WarehouseRepository } from '../../inventory/warehouse.repository';
import { RegionsService } from '../../regions/regions.service';
import { ProductsRepository } from '../../products/catalog/products.repository';
import { ShopsRepository } from '../../shops/shops.repository';
import { UsersService } from '../../users/users.service';
import { Order } from '../entities/order.entity';
import { OrderShippingAddress } from '../entities/order.entity';
import { OrderItemRepository } from '../shared/order-item.repository';
import { OrderNotifyService } from '../shared/order-notify.service';
import { OrderPaymentService } from '../shared/order-payment.service';
import { OrderStatusHistoryRepository } from '../shared/order-status-history.repository';
import { OrderStockService } from '../shared/order-stock.service';
import { toOrderView } from '../shared/order.mapper';
import { formatPayable, resolvePayable } from '../shared/payable-amount';
import { OrderRepository } from '../shared/order.repository';
import {
  generateOrderCode,
  isOrderCodeCollision,
  ORDER_CODE_MAX_ATTEMPTS,
  moneyAdd,
  moneyMul,
  toMoneyString,
} from '../shared/order.util';
import { ShippingQuoteService } from './shipping-quote.service';
import { manualCompletionInstant } from './manual-completion-date';
import { FxService } from '../../fx/fx.service';
import { wholeText } from '../../../common/money/money.util';

export interface CheckoutInput {
  items: Array<{ variantId: string; quantity: number }>;
  shippingAddress: OrderShippingAddress;
  paymentMethod: PaymentMethod;
  note?: string;
  displayCurrency?: string;
  fxAsOf?: string;
  /** C3a: region the order is placed in; absent = the buyer's chosen region. */
  regionCode?: string;
}

export interface ShippingQuoteRequest {
  items: Array<{ variantId: string; quantity: number }>;
  shippingAddress: OrderShippingAddress;
}

export interface ManualOrderInput {
  buyerId: string;
  items: Array<{ variantId: string; quantity: number }>;
  shippingAddress: OrderShippingAddress;
  completionDate: string;
  reason: string;
  /** Whole TWD; absent = the Settings fee. */
  shippingFee?: number;
}

@Injectable()
export class CheckoutService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly variantRepo: VariantRepository,
    private readonly warehouseInvRepo: WarehouseInventoryRepository,
    private readonly warehouseRepo: WarehouseRepository,
    private readonly productsRepo: ProductsRepository,
    private readonly shopsRepo: ShopsRepository,
    private readonly usersService: UsersService,
    private readonly shippingQuote: ShippingQuoteService,
    private readonly payment: OrderPaymentService,
    private readonly stock: OrderStockService,
    private readonly orderNotify: OrderNotifyService,
    private readonly mailService: MailService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
    private readonly fxService: FxService,
    private readonly regions: RegionsService,
  ) {}

  /** Preview fee only — same cart/shop rules as checkout, no stock reserve. */
  async quoteShipping(
    actorId: string,
    actorRoles: UserRole[],
    input: ShippingQuoteRequest,
  ) {
    this.requireCreateOrder(actorRoles);
    return this.quoteShippingForBuyer(actorId, input);
  }

  /** Admin preview fee for a target buyer (own-shop rules apply to that buyer). */
  async quoteShippingAsAdmin(
    actorId: string,
    actorRoles: UserRole[],
    buyerId: string,
    input: ShippingQuoteRequest,
  ) {
    this.requireCreateOnBehalf(actorRoles);
    await this.assertActiveBuyer(buyerId);
    return this.quoteShippingForBuyer(buyerId, input);
  }

  async checkout(
    actorId: string,
    actorRoles: UserRole[],
    input: CheckoutInput,
  ) {
    this.requireCreateOrder(actorRoles);
    return this.placeOrder({
      actorId,
      buyerId: actorId,
      input,
      onBehalf: false,
    });
  }

  /** Admin creates order for a buyer — order.buyerId = target customer. */
  async checkoutAsAdmin(
    actorId: string,
    actorRoles: UserRole[],
    buyerId: string,
    input: CheckoutInput,
  ) {
    this.requireCreateOnBehalf(actorRoles);
    await this.assertActiveBuyer(buyerId);
    return this.placeOrder({
      actorId,
      buyerId,
      input,
      onBehalf: true,
    });
  }

  /**
   * MQ-01: an order typed in by an admin. Same stock, price, shop and region rules as any checkout; it starts PENDING,
   * needs neither a bill nor the shop's bank details, and carries the completion date used as its delivery date.
   */
  async createManualOrder(
    actorId: string,
    actorRoles: UserRole[],
    input: ManualOrderInput,
  ) {
    this.requireCreateOnBehalf(actorRoles);
    await this.assertActiveBuyer(input.buyerId);
    return this.placeOrder({
      actorId,
      buyerId: input.buyerId,
      input: {
        items: input.items,
        shippingAddress: input.shippingAddress,
        paymentMethod: PaymentMethod.OFF_PLATFORM,
      },
      onBehalf: true,
      manual: {
        completedAt: manualCompletionInstant(input.completionDate),
        completionDate: input.completionDate,
        reason: input.reason,
        shippingFee: input.shippingFee,
      },
    });
  }

  private async quoteShippingForBuyer(
    buyerId: string,
    input: ShippingQuoteRequest,
  ) {
    const { shopId, itemCount } = await this.resolveCartShop(
      buyerId,
      input.items,
    );
    const shippingAddress: OrderShippingAddress = {
      ...input.shippingAddress,
      country: input.shippingAddress.country ?? 'VN',
    };
    const { fee } = await this.shippingQuote.quote({
      shopId,
      itemCount,
      shippingAddress,
    });

    return {
      message: 'Shipping quote retrieved successfully',
      data: {
        shopId,
        itemCount,
        shippingFee: Number(fee),
        currency: ORDER_CURRENCY_TWD,
      },
    };
  }

  private async placeOrder(opts: {
    actorId: string;
    buyerId: string;
    input: CheckoutInput;
    onBehalf: boolean;
    manual?: { completedAt: Date; completionDate: string; reason: string; shippingFee?: number };
  }) {
    const { actorId, buyerId, input, onBehalf, manual } = opts;

    this.assertMockPaymentAllowed(input.paymentMethod);

    // C3a: the region the order is stamped with, checked before anything is reserved
    const regionCode = await this.resolveOrderRegion(buyerId, input.regionCode);

    const { merged, variants, shopId } = await this.loadSingleShopCart(
      buyerId,
      input.items,
    );

    if (!manual) {
      await this.assertShopBankInfoForPayment(shopId, input.paymentMethod);
    }

    const variantById = new Map(variants.map((v) => [v.id, v]));
    const productIds = [...new Set(variants.map((v) => v.productId))];
    const products = await this.loadProductSnapshots(productIds);

    const lineRows = merged.map((line) => {
      const variant = variantById.get(line.variantId)!;
      const product = products.get(variant.productId);
      const unitPrice = toMoneyString(Number(variant.sellingPrice));
      const lineTotal = moneyMul(unitPrice, line.quantity);
      const imageSnapshot =
        firstImage(variant.images) ?? firstImage(product?.images) ?? null;
      return {
        variantId: variant.id,
        warehouseId: '', // resolved below
        productId: variant.productId,
        sku: variant.sku,
        titleSnapshot: product?.title ?? variant.sku,
        imageSnapshot,
        unitPrice,
        quantity: line.quantity,
        lineTotal,
      };
    });

    // Resolve warehouse for each line: pick first warehouse with enough available stock
    const warehouses = await this.warehouseRepo.findAllByShop(shopId);
    for (const row of lineRows) {
      let assigned = false;
      for (const wh of warehouses) {
        const inv = await this.warehouseInvRepo.findByWarehouseAndVariant(
          wh.id,
          row.variantId,
        );
        if (inv && inv.availableStock >= row.quantity) {
          row.warehouseId = wh.id;
          assigned = true;
          break;
        }
      }
      if (!assigned) {
        const variant = variantById.get(row.variantId)!;
        throw new InsufficientStockException(
          `Insufficient stock for SKU ${variant.sku} across all warehouses`,
        );
      }
    }

    const itemCount = lineRows.reduce((n, r) => n + r.quantity, 0);
    const shippingAddress: OrderShippingAddress = {
      ...input.shippingAddress,
      country: input.shippingAddress.country ?? 'VN',
    };
    const subtotal = moneyAdd(...lineRows.map((r) => r.lineTotal));
    const shippingFee =
      manual?.shippingFee !== undefined
        ? toMoneyString(manual.shippingFee)
        : (await this.shippingQuote.quote({ shopId, itemCount, shippingAddress })).fee;
    const total = moneyAdd(subtotal, shippingFee);
    const paymentResult = this.payment.resolveInitialStatus(input.paymentMethod);
    const fxSnapshot = await this.fxService.resolveSnapshot(
      input.displayCurrency,
      total,
      input.fxAsOf,
    );

    const order = await this.inTxWithOrderCodeRetry(async (manager) => {
      // C3a: the region must still be enabled when the order is written (the early check ran before this transaction)
      await this.regions.assertEnabledLocked(regionCode, manager);
      await this.stock.reserve(
        lineRows.map((r) => ({
          variantId: r.variantId,
          warehouseId: r.warehouseId,
          quantity: r.quantity,
        })),
        manager,
      );

      const created = await this.orderRepo.insert(
        {
          code: generateOrderCode(),
          buyerId,
          shopId,
          regionCode,
          status: paymentResult.status,
          subtotal,
          shippingFee,
          total,
          currency: ORDER_CURRENCY_TWD,
          displayCurrency: fxSnapshot.displayCurrency,
          fxRate: fxSnapshot.fxRate,
          fxAsOf: fxSnapshot.fxAsOf,
          displayTotal: fxSnapshot.displayTotal,
          paymentMethod: input.paymentMethod,
          shippingAddress,
          note: input.note ?? null,
          paidAt: paymentResult.paidAt,
          manual: manual && {
            completedAt: manual.completedAt,
            reason: manual.reason,
            createdBy: actorId,
          },
        },
        manager,
      );

      await this.itemRepo.insertMany(
        lineRows.map((r) => ({ ...r, orderId: created.id })),
        manager,
      );

      await this.historyRepo.insert(
        {
          orderId: created.id,
          fromStatus: null,
          toStatus: created.status,
          actorId,
          // the reason is internal (order.manualReason + audit): the buyer reads this history
          note: manual
            ? 'Order entered manually by admin'
            : onBehalf
              ? 'Order placed by admin on behalf of buyer'
              : 'Order placed',
        },
        manager,
      );

      return created;
    });

    const items = await this.itemRepo.findByOrderId(order.id);

    if (onBehalf) {
      await this.notifyBuyerOrderPlacedByAdmin(order);
    }
    await this.notifySellerNewOrder(order);

    this.audit.info({
      action: manual ? 'admin.order.manual_create' : onBehalf ? 'admin.order.checkout' : 'order.checkout',
      outcome: 'success',
      actorId,
      resourceType: 'order',
      resourceId: order.id,
      meta: {
        shopId,
        buyerId,
        onBehalf,
        regionCode,
        status: order.status,
        total: order.total,
        itemCount: items.length,
        ...(manual && {
          reason: manual.reason,
          completionDate: manual.completionDate,
          shippingFee: order.shippingFee,
          createdAt: order.createdAt,
        }),
      },
    });

    return {
      message: onBehalf
        ? 'Order placed for buyer successfully'
        : 'Order placed successfully',
      data: toOrderView(order, items),
    };
  }

  /**
   * C3a: the order region is the one named in the request, else the region the BUYER has chosen (also for an
   * order an admin places on behalf of that buyer). It must exist and be enabled: 400 REGION_INVALID.
   */
  private async resolveOrderRegion(
    buyerId: string,
    requested: string | undefined,
  ): Promise<string> {
    if (requested !== undefined) {
      return (await this.regions.assertEnabled(requested)).code;
    }
    const buyer = await this.usersService.findById(buyerId);
    if (!buyer) throw new UserNotFoundException();
    return (await this.regions.assertEnabled(buyer.regionCode)).code;
  }

  private async notifyBuyerOrderPlacedByAdmin(order: Order): Promise<void> {
    // MQ-01: a manual order is already arranged with the admin, never ask the buyer to pay in the app
    const needsPayment = order.status === OrderStatus.PENDING && !order.manualCompletedAt;
    const title = needsPayment
      ? 'Order created — payment needed'
      : 'Order created for you';
    const body = needsPayment
      ? `Support created order ${order.code}. Please open the app to review and complete payment (amount to pay ${formatPayable(order)}).`
      : `Support created order ${order.code} for you (amount ${formatPayable(order)}, status ${order.status}).`;

    await this.orderNotify.toUser(
      order.buyerId,
      title,
      body,
      needsPayment
        ? NotificationType.ORDER_CREATED_PAYMENT_NEEDED
        : NotificationType.ORDER_CREATED_BY_ADMIN,
      { orderId: order.id, shopId: order.shopId },
    );

    try {
      const buyer = await this.usersService.findById(order.buyerId);
      if (!buyer?.email) return;
      await this.mailService.send({
        template: 'ORDER_PLACED_BY_ADMIN',
        to: buyer.email,
        variables: {
          orderCode: order.code,
          message: needsPayment
            ? 'Please open the app to review this order and complete payment.'
            : order.manualCompletedAt
              ? 'An administrator entered this order for you. Open the app to see it.'
              : 'Your order is already marked paid in the system. Open the app to track shipping.',
          total: wholeText(resolvePayable(order).payableAmount),
          currency: resolvePayable(order).payableCurrency,
          status: order.status,
        },
      });
    } catch (err) {
      this.audit.error({
        action: 'admin.order.checkout_mail',
        outcome: 'failure',
        resourceType: 'order',
        resourceId: order.id,
        reason: 'Failed to send order-placed-by-admin email',
        meta: { toBuyerId: order.buyerId },
        err,
      });
    }
  }

  /** In-app only — shop owner when a new order lands on their shop. */
  private async notifySellerNewOrder(order: Order): Promise<void> {
    await this.orderNotify.toShopOwner(
      order.shopId,
      'New order',
      `Order ${order.code} placed (amount ${formatPayable(order)}, status ${order.status}).`,
      NotificationType.ORDER_NEW,
      { orderId: order.id, shopId: order.shopId },
      { skipUserId: order.buyerId },
    );
  }

  private requireCreateOrder(actorRoles: UserRole[]): void {
    if (!this.rbac.can(actorRoles, Permission.CREATE_ORDER)) {
      throw new ForbiddenActionException();
    }
  }

  private requireCreateOnBehalf(actorRoles: UserRole[]): void {
    this.requireCreateOrder(actorRoles);
    const scope = this.rbac.getScope(actorRoles, Permission.CREATE_ORDER);
    if (scope !== PermissionScope.ALL) {
      throw new ForbiddenActionException();
    }
  }

  private assertMockPaymentAllowed(paymentMethod: PaymentMethod): void {
    if (paymentMethod !== PaymentMethod.MOCK) return;
    const allowMock = process.env.ALLOW_MOCK_PAYMENT;
    if (
      allowMock !== 'true' &&
      (process.env.NODE_ENV === 'production' || allowMock === 'false')
    ) {
      throw new BadRequestException('MOCK payment is disabled');
    }
  }

  private async assertActiveBuyer(buyerId: string): Promise<void> {
    const buyer = await this.usersService.findById(buyerId);
    if (!buyer || buyer.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }
    if (buyer.status !== UserStatus.ACTIVE) {
      throw new ForbiddenActionException();
    }
  }

  /**
   * A unique violation aborts the whole Postgres transaction (stock reserve
   * included), so retry the entire transaction with a fresh code.
   */
  private async inTxWithOrderCodeRetry<T>(
    run: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.dataSource.transaction(run);
      } catch (err) {
        if (!isOrderCodeCollision(err) || attempt >= ORDER_CODE_MAX_ATTEMPTS) {
          throw err;
        }
      }
    }
  }

  private async resolveCartShop(
    buyerId: string,
    items: Array<{ variantId: string; quantity: number }>,
  ): Promise<{ shopId: string; itemCount: number }> {
    const { merged, shopId } = await this.loadSingleShopCart(buyerId, items);
    const itemCount = merged.reduce((n, r) => n + r.quantity, 0);
    return { shopId, itemCount };
  }

  private async loadSingleShopCart(
    buyerId: string,
    items: Array<{ variantId: string; quantity: number }>,
  ) {
    const merged = this.mergeItems(items);
    const variants = await this.variantRepo.findByIds(
      merged.map((i) => i.variantId),
    );
    if (variants.length !== merged.length) {
      throw new VariantNotFoundException();
    }

    const shopIds = new Set(variants.map((v) => v.shopId));
    if (shopIds.size !== 1) {
      throw new OrderMultiShopException();
    }
    const shopId = variants[0].shopId;
    await this.assertNotOwnShop(buyerId, shopId);

    return { merged, variants, shopId };
  }

  private mergeItems(
    items: Array<{ variantId: string; quantity: number }>,
  ): Array<{ variantId: string; quantity: number }> {
    const map = new Map<string, number>();
    for (const item of items) {
      map.set(item.variantId, (map.get(item.variantId) ?? 0) + item.quantity);
    }
    return [...map.entries()].map(([variantId, quantity]) => ({
      variantId,
      quantity,
    }));
  }

  private async assertNotOwnShop(
    buyerId: string,
    shopId: string,
  ): Promise<void> {
    const shop = await this.shopsRepo.findById(shopId);
    if (!shop || shop.isSuspended || shop.status !== ShopStatus.APPROVED) {
      throw new ShopNotEligibleException(
        'This shop is not available for orders',
      );
    }
    if (shop.ownerId === buyerId) {
      throw new OrderOwnShopForbiddenException();
    }
    const user = await this.usersService.findById(buyerId);
    if (user?.shopId === shopId) {
      throw new OrderOwnShopForbiddenException();
    }
  }

  /**
   * OFF_PLATFORM (and legacy COD) require shop bankInfo for buyer transfer.
   * MOCK skips the check for test checkouts.
   */
  private async assertShopBankInfoForPayment(
    shopId: string,
    paymentMethod: PaymentMethod,
  ): Promise<void> {
    if (paymentMethod === PaymentMethod.MOCK) return;

    const shop = await this.shopsRepo.findById(shopId);
    const bank = shop?.bankInfo;
    if (
      !bank?.bankName?.trim() ||
      !bank?.accountNumber?.trim() ||
      !bank?.accountName?.trim()
    ) {
      throw new ShopBankInfoRequiredException();
    }
  }

  private async loadProductSnapshots(
    productIds: string[],
  ): Promise<Map<string, { title: string; images: string[] }>> {
    const map = new Map<string, { title: string; images: string[] }>();
    for (const id of productIds) {
      const product = await this.productsRepo.findById(id);
      // P1: only catalog-visible (ACTIVE) products are purchasable.
      if (!product || product.status !== ProductStatus.ACTIVE) {
        throw new ProductNotActiveException();
      }
      map.set(id, {
        title: product.title,
        images: product.images ?? [],
      });
    }
    return map;
  }
}

function firstImage(images: string[] | null | undefined): string | null {
  if (!images?.length) return null;
  const url = images[0]?.trim();
  return url ? url : null;
}
