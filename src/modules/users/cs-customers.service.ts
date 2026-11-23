import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  ForbiddenActionException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import {
  getSkipTake,
  normalizePagination,
  PaginationInput,
  toPaginatedData,
} from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { Order } from '../orders/entities/order.entity';
import { RmaRequest } from '../orders/entities/rma-request.entity';
import { Shop } from '../shops/entities/shop.entity';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

type ActorRef = { id: string; roles: UserRole[] };

@Injectable()
export class CsCustomersService {
  constructor(
    private readonly usersService: UsersService,
    private readonly rbac: RbacService,
    @InjectRepository(User)
    private readonly usersOrm: Repository<User>,
    @InjectRepository(Order)
    private readonly ordersOrm: Repository<Order>,
    @InjectRepository(RmaRequest)
    private readonly rmaOrm: Repository<RmaRequest>,
    @InjectRepository(Shop)
    private readonly shopsOrm: Repository<Shop>,
  ) {}

  async search(
    actor: ActorRef,
    input: { q?: string; status?: string; page?: number; pageSize?: number },
  ) {
    const shopId = await this.resolveShopRestriction(actor);
    const pagination = normalizePagination(input.page, input.pageSize);

    const qb = this.usersOrm
      .createQueryBuilder('u')
      .where('u.status != :deleted', { deleted: UserStatus.DELETED })
      .andWhere("u.roles LIKE '%BUYER%'");

    if (shopId) {
      // N2: SHOP scope only sees buyers who ordered from the caller's own shop.
      qb.andWhere(
        'EXISTS (SELECT 1 FROM orders o WHERE o.buyer_id = u.id AND o.shop_id = :shopId)',
        { shopId },
      );
    }

    if (input.q) {
      const like = `%${input.q.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(u.email) LIKE :q OR LOWER(u.full_name) LIKE :q)',
        { q: like },
      );
    }

    if (
      input.status === UserStatus.ACTIVE ||
      input.status === UserStatus.LOCKED ||
      input.status === UserStatus.PENDING_ACTIVATION
    ) {
      qb.andWhere('u.status = :status', { status: input.status });
    }

    const { skip, take } = getSkipTake(pagination);
    qb.orderBy('u.createdAt', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();

    return {
      message: 'Customers found',
      data: toPaginatedData(
        items.map((u) => this.toCustomerView(u)),
        total,
        pagination,
      ),
    };
  }

  async getDetail(actor: ActorRef, userId: string) {
    const shopId = await this.resolveShopRestriction(actor);
    if (shopId) await this.assertCustomerOfShop(shopId, userId);
    const user = await this.usersOrm.findOne({
      where: { id: userId },
    });
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }

    const shopFilter = shopId ? { shopId } : {};
    const [orderCount, rmaCount, recentOrders] = await Promise.all([
      this.ordersOrm.count({ where: { buyerId: userId, ...shopFilter } }),
      this.rmaOrm.count({ where: { buyerId: userId, ...shopFilter } }),
      this.ordersOrm.find({
        where: { buyerId: userId, ...shopFilter },
        order: { createdAt: 'DESC' },
        take: 5,
      }),
    ]);

    return {
      message: 'Customer detail retrieved',
      data: {
        ...this.toCustomerView(user),
        stats: {
          totalOrders: orderCount,
          totalRma: rmaCount,
        },
        recentOrders: recentOrders.map((o) => ({
          id: o.id,
          code: o.code,
          status: o.status,
          total: o.total,
          currency: o.currency,
          createdAt: o.createdAt,
        })),
      },
    };
  }

  async getOrders(
    actor: ActorRef,
    userId: string,
    pagination: PaginationInput,
  ) {
    const shopId = await this.resolveShopRestriction(actor);
    if (shopId) await this.assertCustomerOfShop(shopId, userId);
    const user = await this.usersOrm.findOne({ where: { id: userId } });
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }

    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.ordersOrm.findAndCount({
      where: { buyerId: userId, ...(shopId ? { shopId } : {}) },
      order: { createdAt: 'DESC' },
      skip,
      take,
    });

    return {
      message: 'Customer orders retrieved',
      data: toPaginatedData(
        items.map((o) => ({
          id: o.id,
          code: o.code,
          shopId: o.shopId,
          status: o.status,
          subtotal: o.subtotal,
          shippingFee: o.shippingFee,
          total: o.total,
          currency: o.currency,
          paymentMethod: o.paymentMethod,
          createdAt: o.createdAt,
          deliveredAt: o.deliveredAt,
        })),
        total,
        pagination,
      ),
    };
  }

  private toCustomerView(user: User) {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: user.roles,
      regionCode: user.regionCode,
      createdAt: user.createdAt,
    };
  }

  /** null = unrestricted (platform CS/Accountant/Admin); otherwise the own shop id (seller, or staff bound to a shop). */
  private async resolveShopRestriction(actor: ActorRef): Promise<string | null> {
    if (!this.rbac.can(actor.roles, Permission.VIEW_CUST_DATA)) {
      throw new ForbiddenActionException();
    }
    const scope = this.rbac.getScope(actor.roles, Permission.VIEW_CUST_DATA);
    // Fail closed: only platform-wide grants are unrestricted; SHOP, SELF or
    // anything unexpected is limited to the caller's own shop's customers.
    if (scope === PermissionScope.ALL || scope === PermissionScope.APPROVE) {
      // N1: a CS / accountant bound to a shop (users.shop_id) sees that shop's customers only
      return this.usersService.resolveStaffBoundShopId(actor.id, actor.roles);
    }
    const shop = await this.shopsOrm.findOne({ where: { ownerId: actor.id } });
    if (!shop) throw new ForbiddenActionException();
    return shop.id;
  }

  /** Other shops' customers look like "not found". */
  private async assertCustomerOfShop(
    shopId: string,
    buyerId: string,
  ): Promise<void> {
    const n = await this.ordersOrm.count({ where: { buyerId, shopId } });
    if (n === 0) throw new UserNotFoundException();
  }
}
