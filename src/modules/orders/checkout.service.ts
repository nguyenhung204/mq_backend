import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { ORDER_CURRENCY_USD } from '../../common/constants/order.constants';
import { Permission } from '../../common/constants/permissions';
import { PaymentMethod } from '../../common/constants/payment-method';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  OrderMultiShopException,
  OrderOwnShopForbiddenException,
  VariantNotFoundException,
} from '../../common/errors/domain.exceptions';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { VariantRepository } from '../inventory/variant.repository';
import { ProductsRepository } from '../products/products.repository';
import { ShopsRepository } from '../shops/shops.repository';
import { UsersService } from '../users/users.service';
import { OrderShippingAddress } from './entities/order.entity';
import { OrderItemRepository } from './order-item.repository';
import { OrderPaymentService } from './order-payment.service';
import { OrderStatusHistoryRepository } from './order-status-history.repository';
import { OrderStockService } from './order-stock.service';
import { toOrderView } from './order.mapper';
import { OrderRepository } from './order.repository';
import {
  generateOrderCode,
  moneyAdd,
  moneyMul,
  toMoneyString,
} from './order.util';
import { ShippingQuoteService } from './shipping-quote.service';

export interface CheckoutInput {
  items: Array<{ variantId: string; quantity: number }>;
  shippingAddress: OrderShippingAddress;
  paymentMethod: PaymentMethod;
  note?: string;
}

@Injectable()
export class CheckoutService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly orderRepo: OrderRepository,
    private readonly itemRepo: OrderItemRepository,
    private readonly historyRepo: OrderStatusHistoryRepository,
    private readonly variantRepo: VariantRepository,
    private readonly productsRepo: ProductsRepository,
    private readonly shopsRepo: ShopsRepository,
    private readonly usersService: UsersService,
    private readonly shippingQuote: ShippingQuoteService,
    private readonly payment: OrderPaymentService,
    private readonly stock: OrderStockService,
    private readonly rbac: RbacService,
    private readonly audit: AuditLogger,
  ) {}

  async checkout(buyerId: string, buyerRoles: UserRole[], input: CheckoutInput) {
    if (!this.rbac.can(buyerRoles, Permission.CREATE_ORDER)) {
      throw new ForbiddenActionException();
    }

    const merged = this.mergeItems(input.items);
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

    const variantById = new Map(variants.map((v) => [v.id, v]));
    const productIds = [...new Set(variants.map((v) => v.productId))];
    const titles = await this.loadProductTitles(productIds);

    const lineRows = merged.map((line) => {
      const variant = variantById.get(line.variantId)!;
      const unitPrice = toMoneyString(Number(variant.sellingPrice));
      const lineTotal = moneyMul(unitPrice, line.quantity);
      return {
        variantId: variant.id,
        productId: variant.productId,
        sku: variant.sku,
        titleSnapshot: titles.get(variant.productId) ?? variant.sku,
        unitPrice,
        quantity: line.quantity,
        lineTotal,
      };
    });

    const subtotal = moneyAdd(...lineRows.map((r) => r.lineTotal));
    const { fee: shippingFee } = await this.shippingQuote.quote({
      shopId,
      itemCount: lineRows.reduce((n, r) => n + r.quantity, 0),
    });
    const total = moneyAdd(subtotal, shippingFee);
    const paymentResult = this.payment.resolveInitialStatus(input.paymentMethod);

    const order = await this.dataSource.transaction(async (manager) => {
      await this.stock.reserve(
        lineRows.map((r) => ({
          variantId: r.variantId,
          quantity: r.quantity,
        })),
        manager,
      );

      const created = await this.orderRepo.insert(
        {
          code: generateOrderCode(),
          buyerId,
          shopId,
          status: paymentResult.status,
          subtotal,
          shippingFee,
          total,
          currency: ORDER_CURRENCY_USD,
          paymentMethod: input.paymentMethod,
          shippingAddress: {
            ...input.shippingAddress,
            country: input.shippingAddress.country ?? 'VN',
          },
          note: input.note ?? null,
          paidAt: paymentResult.paidAt,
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
          actorId: buyerId,
          note: 'Order placed',
        },
        manager,
      );

      return created;
    });

    const items = await this.itemRepo.findByOrderId(order.id);

    this.audit.info({
      action: 'order.checkout',
      outcome: 'success',
      actorId: buyerId,
      resourceType: 'order',
      resourceId: order.id,
      meta: {
        shopId,
        status: order.status,
        total: order.total,
        itemCount: items.length,
      },
    });

    return {
      message: 'Order placed successfully',
      data: toOrderView(order, items),
    };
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
    if (shop?.ownerId === buyerId) {
      throw new OrderOwnShopForbiddenException();
    }
    const user = await this.usersService.findById(buyerId);
    if (user?.shopId === shopId) {
      throw new OrderOwnShopForbiddenException();
    }
  }

  private async loadProductTitles(
    productIds: string[],
  ): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const id of productIds) {
      const product = await this.productsRepo.findById(id);
      if (product) map.set(id, product.title);
    }
    return map;
  }
}
