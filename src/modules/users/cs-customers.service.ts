import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Permission } from '../../common/constants/permissions';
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
import { User } from './entities/user.entity';
import { UsersService } from './users.service';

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
  ) {}

  async search(
    actorRoles: UserRole[],
    input: { q?: string; status?: string; page?: number; pageSize?: number },
  ) {
    this.assertAccess(actorRoles);
    const pagination = normalizePagination(input.page, input.pageSize);

    const qb = this.usersOrm
      .createQueryBuilder('u')
      .where('u.status != :deleted', { deleted: UserStatus.DELETED })
      .andWhere("u.roles LIKE '%BUYER%'");

    if (input.q) {
      const like = `%${input.q.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(u.email) LIKE :q OR LOWER(u.full_name) LIKE :q)',
        { q: like },
      );
    }

    if (input.status === UserStatus.ACTIVE || input.status === UserStatus.LOCKED) {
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

  async getDetail(actorRoles: UserRole[], userId: string) {
    this.assertAccess(actorRoles);
    const user = await this.usersOrm.findOne({
      where: { id: userId },
    });
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }

    const [orderCount, rmaCount, recentOrders] = await Promise.all([
      this.ordersOrm.count({ where: { buyerId: userId } }),
      this.rmaOrm.count({ where: { buyerId: userId } }),
      this.ordersOrm.find({
        where: { buyerId: userId },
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
    actorRoles: UserRole[],
    userId: string,
    pagination: PaginationInput,
  ) {
    this.assertAccess(actorRoles);
    const user = await this.usersOrm.findOne({ where: { id: userId } });
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }

    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.ordersOrm.findAndCount({
      where: { buyerId: userId },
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
      createdAt: user.createdAt,
    };
  }

  private assertAccess(actorRoles: UserRole[]): void {
    if (!this.rbac.can(actorRoles, Permission.VIEW_CUST_DATA)) {
      throw new ForbiddenActionException();
    }
  }
}
