import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { NotificationType } from '../../../common/constants/notification-type';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { PayoutStatus } from '../../../common/constants/payout-status';
import {
  ForbiddenActionException,
  PayoutNoSettlementsException,
  PayoutNotFoundException,
  PayoutNotPendingException,
  ShopBankInfoRequiredException,
  ShopNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { assertMakerChecker } from '../../../common/rbac/maker-checker';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { MailService } from '../../../infra/mail/mail.service';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { NotificationCenter } from '../../notifications/notification-center.service';
import { Order } from '../../orders/entities/order.entity';
import { SellerSettlementRepository } from '../../orders/settlements/seller-settlement.repository';
import { UsersService } from '../../users/users.service';
import { ShopsRepository } from '../../shops/shops.repository';
import { FinanceConfigService } from '../config/finance-config.service';
import { CreateSellerPayoutDto } from '../dto/seller-payout.dto';
import { SellerPayout } from '../entities/seller-payout.entity';
import {
  ListPayoutsFilter,
  SellerPayoutRepository,
} from './seller-payout.repository';
import { wholeText } from '../../../common/money/money.util';
import { truncWholeProduct } from '../../commission/money-alloc';

@Injectable()
export class SellerPayoutService {
  constructor(
    private readonly payoutRepo: SellerPayoutRepository,
    private readonly settlementRepo: SellerSettlementRepository,
    private readonly financeConfig: FinanceConfigService,
    private readonly shopsRepo: ShopsRepository,
    private readonly audit: AuditLogger,
    private readonly notificationCenter: NotificationCenter,
    private readonly mailService: MailService,
    private readonly usersService: UsersService,
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
  ) {}

  async create(actor: AuthUser, dto: CreateSellerPayoutDto) {
    this.assertCanCreate(actor);
    const shop = await this.shopsRepo.findById(dto.shopId);
    if (!shop) throw new ShopNotFoundException();
    const bank = shop.bankInfo;
    if (
      !bank?.bankName?.trim() ||
      !bank?.accountNumber?.trim() ||
      !bank?.accountName?.trim()
    ) {
      throw new ShopBankInfoRequiredException(
        'Shop must configure bank info before creating a shop reconciliation slip',
      );
    }

    const periodStart = new Date(dto.periodStart);
    const periodEnd = new Date(dto.periodEnd);
    const settlements =
      await this.settlementRepo.findPendingReconcileForShopInPeriod(
        dto.shopId,
        periodStart,
        periodEnd,
      );
    if (settlements.length === 0) {
      throw new PayoutNoSettlementsException();
    }

    const config = await this.financeConfig.requireActive();
    const feePct = Number(config.platformFeePercent);
    const gross = settlements.reduce((sum, s) => sum + Number(s.amount), 0);
    const orderIds = settlements.map((s) => s.orderId);
    const orderRows = await this.orders.find({
      where: { id: In(orderIds) },
      select: ['id', 'shippingFee'],
    });
    const shipping = orderRows.reduce(
      (sum, o) => sum + Number(o.shippingFee),
      0,
    );
    // MQ-07: the fee is whole TWD, cut down
    const platformFee = truncWholeProduct(Math.round(gross * 100) / 100, feePct, 100);
    const net = Math.max(0, gross - platformFee - shipping);

    const payout = await this.payoutRepo.insertWithItems({
      shopId: dto.shopId,
      periodStart,
      periodEnd,
      grossRevenue: gross.toFixed(2),
      platformFee: platformFee.toFixed(2),
      shippingFee: shipping.toFixed(2),
      netAmount: net.toFixed(2),
      currency: settlements[0].currency,
      createdByUserId: actor.id,
      items: settlements.map((s) => ({
        settlementId: s.id,
        orderId: s.orderId,
        amount: s.amount,
      })),
    });

    this.audit.info({
      action: 'admin.finance.payout.create',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'seller_payout',
      resourceId: payout.id,
      meta: { shopId: dto.shopId, count: settlements.length },
    });

    return {
      message: 'Shop reconciliation slip created',
      data: await this.toView(payout),
    };
  }

  async list(actor: AuthUser, filter: ListPayoutsFilter) {
    const ownShopId = await this.resolveOwnShopId(actor);
    const result = await this.payoutRepo.list(
      ownShopId ? { ...filter, shopId: ownShopId } : filter,
    );
    const views = await Promise.all(
      result.items.map((p) => this.toView(p)),
    );
    return {
      message: 'Shop reconciliations retrieved successfully',
      data: toPaginatedData(views, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  async get(actor: AuthUser, payoutId: string) {
    const ownShopId = await this.resolveOwnShopId(actor);
    const payout = await this.findOrFail(payoutId);
    // A1: another shop's slip looks like "not found" to a SHOP-scoped caller.
    if (ownShopId && payout.shopId !== ownShopId) {
      throw new PayoutNotFoundException();
    }
    return {
      message: 'Shop reconciliation retrieved successfully',
      data: await this.toView(payout),
    };
  }

  async approve(actor: AuthUser, payoutId: string) {
    this.assertCanApprove(actor);
    const payout = await this.findOrFail(payoutId);
    await this.assertWithinStaffShop(actor, payout);
    const { selfApproved } = assertMakerChecker(actor, payout.createdByUserId);
    if (payout.status !== PayoutStatus.PENDING) {
      throw new PayoutNotPendingException();
    }

    const shop = await this.shopsRepo.findById(payout.shopId);
    if (!shop) throw new ShopNotFoundException();

    // Off-platform: reconciliation only — do NOT credit seller wallet.
    // Locked + status re-checked + settlements PAID_OUT in one transaction.
    const saved = await this.payoutRepo.approvePending(payoutId, actor.id);

    this.audit.info({
      action: 'admin.finance.payout.approve',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'seller_payout',
      resourceId: saved.id,
      meta: {
        shopId: payout.shopId,
        netAmount: saved.netAmount,
        offPlatform: true,
        noWalletCredit: true,
        selfApproved,
      },
    });

    await this.notifyShopOwner(saved, {
      title: 'Payout reconciliation recorded',
      body: `Your payout of ${wholeText(saved.netAmount)} ${saved.currency} was recorded for reconciliation (no wallet credit).`,
      type: NotificationType.SELLER_PAYOUT_COMPLETED,
      template: 'SELLER_PAYOUT_COMPLETED',
    });

    return {
      message: 'Shop reconciliation recorded (no wallet credit)',
      data: await this.toView(saved),
    };
  }

  async reject(actor: AuthUser, payoutId: string, reason: string) {
    this.assertCanApprove(actor);
    const payout = await this.findOrFail(payoutId);
    await this.assertWithinStaffShop(actor, payout);
    const { selfApproved } = assertMakerChecker(actor, payout.createdByUserId);
    if (payout.status !== PayoutStatus.PENDING) {
      throw new PayoutNotPendingException();
    }

    const { payout: saved, settlementIds } = await this.payoutRepo.rejectPending(
      payoutId,
      actor.id,
      reason.trim(),
    );

    this.audit.info({
      action: 'admin.finance.payout.reject',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'seller_payout',
      resourceId: saved.id,
      meta: { selfApproved, settlementIds },
    });

    // Notify seller
    await this.notifyShopOwner(saved, {
      title: 'Payout rejected',
      body: `Your payout of ${wholeText(saved.netAmount)} ${saved.currency} was rejected. Reason: ${saved.rejectionReason}`,
      type: NotificationType.SELLER_PAYOUT_REJECTED,
      template: 'SELLER_PAYOUT_REJECTED',
    });

    return {
      message: 'Shop reconciliation rejected',
      data: await this.toView(saved),
    };
  }

  private async toView(payout: SellerPayout) {
    const items = await this.payoutRepo.listItems(payout.id);

    // Fetch order codes for items
    const orderIds = [...new Set(items.map((i) => i.orderId).filter(Boolean))];
    const orderRows =
      orderIds.length > 0
        ? await this.orders.find({
            where: { id: In(orderIds) },
            select: ['id', 'code'],
          })
        : [];
    const orderCodeMap = new Map(orderRows.map((o) => [o.id, o.code]));

    return {
      id: payout.id,
      shopId: payout.shopId,
      periodStart: payout.periodStart.toISOString(),
      periodEnd: payout.periodEnd.toISOString(),
      grossRevenue: payout.grossRevenue,
      platformFee: payout.platformFee,
      shippingFee: payout.shippingFee,
      netAmount: payout.netAmount,
      currency: payout.currency,
      status: payout.status,
      rejectionReason: payout.rejectionReason,
      createdByUserId: payout.createdByUserId,
      approvedByUserId: payout.approvedByUserId,
      completedAt: payout.completedAt?.toISOString() ?? null,
      gatewayRef: payout.gatewayRef,
      items: items.map((i) => ({
        id: i.id,
        settlementId: i.settlementId,
        orderId: i.orderId,
        orderCode: orderCodeMap.get(i.orderId) ?? null,
        amount: i.amount,
      })),
      createdAt: payout.createdAt.toISOString(),
      updatedAt: payout.updatedAt.toISOString(),
    };
  }

  private async findOrFail(id: string): Promise<SellerPayout> {
    const payout = await this.payoutRepo.findById(id);
    if (!payout) throw new PayoutNotFoundException();
    return payout;
  }

  private assertCanCreate(actor: AuthUser): void {
    const scope = resolvePermissionScope(actor.roles, Permission.PAYOUT_SELLER);
    if (scope !== PermissionScope.ALL) {
      throw new ForbiddenActionException();
    }
  }

  /** Checker: ALL, or APPROVE scope (route carries @ApprovalAction). */
  private assertCanApprove(actor: AuthUser): void {
    const scope = resolvePermissionScope(actor.roles, Permission.PAYOUT_SELLER);
    if (scope !== PermissionScope.ALL && scope !== PermissionScope.APPROVE) {
      throw new ForbiddenActionException();
    }
  }

  /**
   * N1: a staff account bound to a shop (users.shop_id) decides only that shop's reconciliations; another shop's slip looks "not found"
   * (the same answer as an id that does not exist). Platform staff and ADMIN / SUPER_ADMIN are not bound.
   */
  private async assertWithinStaffShop(actor: AuthUser, payout: SellerPayout): Promise<void> {
    const bound = await this.usersService.resolveStaffBoundShopId(actor.id, actor.roles);
    if (bound && bound !== payout.shopId) throw new PayoutNotFoundException();
  }

  /** null = platform-wide reader (ALL/APPROVE, not bound to a shop); SHOP scope or a shop-bound staff account → that shop id. */
  private async resolveOwnShopId(actor: AuthUser): Promise<string | null> {
    const scope = resolvePermissionScope(actor.roles, Permission.PAYOUT_SELLER);
    if (scope === PermissionScope.ALL || scope === PermissionScope.APPROVE) {
      return this.usersService.resolveStaffBoundShopId(actor.id, actor.roles);
    }
    if (scope !== PermissionScope.SHOP) {
      throw new ForbiddenActionException();
    }
    const shop = await this.shopsRepo.findByOwnerId(actor.id);
    if (!shop) throw new ForbiddenActionException();
    return shop.id;
  }

  private async notifyShopOwner(
    payout: SellerPayout,
    input: {
      title: string;
      body: string;
      type: NotificationType;
      template: 'SELLER_PAYOUT_COMPLETED' | 'SELLER_PAYOUT_REJECTED';
    },
  ): Promise<void> {
    const shop = await this.shopsRepo.findById(payout.shopId);
    if (!shop) return;

    await this.notificationCenter.dispatch({
      type: input.type,
      meta: { payoutId: payout.id, shopId: payout.shopId, amount: payout.netAmount },
      context: {
        shopId: payout.shopId,
        title: input.title,
        body: input.body,
      },
    });

    try {
      const owner = await this.usersService.findByIdOrFail(shop.ownerId);
      await this.mailService.send({
        template: input.template,
        to: owner.email,
        variables: {
          shopName: shop.name,
          amount: `${wholeText(payout.netAmount)} ${payout.currency}`,
          reason: payout.rejectionReason ?? '',
          payoutId: payout.id,
        },
      });
    } catch {
      // Fire-and-forget — mail failure should not break the response
    }
  }
}
