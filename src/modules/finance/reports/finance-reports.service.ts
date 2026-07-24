import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import { Between, FindOptionsWhere, Repository } from 'typeorm';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import { UserRole } from '../../../common/constants/user-role';
import { ForbiddenActionException } from '../../../common/errors/domain.exceptions';
import {
  normalizePagination,
  toPaginatedData,
} from '../../../common/pagination';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { StorageService } from '../../../infra/storage/storage.service';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { Order } from '../../orders/entities/order.entity';
import { ShopsRepository } from '../../shops/shops.repository';
import { SellerPayout } from '../entities/seller-payout.entity';
import {
  ExportFinanceReportDto,
  ListFinanceTransactionsQueryDto,
} from '../dto/finance-report.dto';

type TxRow = {
  type: 'ORDER' | 'PAYOUT';
  id: string;
  shopId: string | null;
  buyerId: string | null;
  amount: string;
  currency: string;
  status: string;
  occurredAt: string;
  ref: string | null;
};

@Injectable()
export class FinanceReportsService {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(SellerPayout)
    private readonly payouts: Repository<SellerPayout>,
    private readonly shopsRepo: ShopsRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditLogger,
  ) {}

  async list(actor: AuthUser, query: ListFinanceTransactionsQueryDto) {
    this.assertCanView(actor);
    const scope = await this.resolveScope(actor, query.shopId);
    const type = query.type ?? 'ALL';
    const rows = await this.collect(scope, query.startDate, query.endDate, type);
    rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

    const pagination = normalizePagination(query.page, query.pageSize);
    const start = (pagination.page - 1) * pagination.pageSize;
    const pageItems = rows.slice(start, start + pagination.pageSize);

    return {
      message: 'Finance transactions retrieved successfully',
      data: toPaginatedData(pageItems, rows.length, pagination),
    };
  }

  async export(actor: AuthUser, dto: ExportFinanceReportDto) {
    this.assertCanExport(actor);
    const scope = await this.resolveScope(actor, dto.shopId);
    const type = dto.type ?? 'ALL';
    const format = dto.format ?? 'CSV';
    const rows = await this.collect(scope, dto.startDate, dto.endDate, type);
    rows.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));

    const csv = this.toCsv(rows);
    // XLSX requested → still emit CSV content with .xlsx name in MVP stub
    // (real XLSX lib can replace later).
    const ext = format === 'XLSX' ? 'xlsx' : 'csv';
    const contentType =
      format === 'XLSX'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8';
    const key = `reports/finance/${actor.id}/${randomUUID()}.${ext}`;
    const fileUrl = await this.storage.uploadObject(
      key,
      Buffer.from(csv, 'utf8'),
      contentType,
    );

    this.audit.info({
      action: 'finance.report.export',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'finance_report',
      resourceId: key,
      meta: { format, type, count: rows.length },
    });

    return {
      message: 'Finance report exported successfully',
      data: { fileUrl, format, rowCount: rows.length },
    };
  }

  private async collect(
    scope: { buyerId?: string; shopId?: string },
    startDate?: string,
    endDate?: string,
    type: 'ORDER' | 'PAYOUT' | 'ALL' = 'ALL',
  ): Promise<TxRow[]> {
    const rows: TxRow[] = [];
    const start = startDate ? new Date(startDate) : undefined;
    const end = endDate ? new Date(endDate) : undefined;

    if (type === 'ORDER' || type === 'ALL') {
      const where: FindOptionsWhere<Order> = {};
      if (scope.buyerId) where.buyerId = scope.buyerId;
      if (scope.shopId) where.shopId = scope.shopId;
      if (start && end) where.createdAt = Between(start, end);
      const orders = await this.orders.find({
        where,
        order: { createdAt: 'DESC' },
        take: 1000,
      });
      for (const o of orders) {
        rows.push({
          type: 'ORDER',
          id: o.id,
          shopId: o.shopId,
          buyerId: o.buyerId,
          amount: o.total,
          currency: o.currency,
          status: o.status,
          occurredAt: o.createdAt.toISOString(),
          ref: o.code,
        });
      }
    }

    if ((type === 'PAYOUT' || type === 'ALL') && !scope.buyerId) {
      const where: FindOptionsWhere<SellerPayout> = {};
      if (scope.shopId) where.shopId = scope.shopId;
      if (start && end) where.createdAt = Between(start, end);
      const payouts = await this.payouts.find({
        where,
        order: { createdAt: 'DESC' },
        take: 1000,
      });
      for (const p of payouts) {
        rows.push({
          type: 'PAYOUT',
          id: p.id,
          shopId: p.shopId,
          buyerId: null,
          amount: p.netAmount,
          currency: p.currency,
          status: p.status,
          occurredAt: p.createdAt.toISOString(),
          ref: p.gatewayRef,
        });
      }
    }

    return rows;
  }

  private async resolveScope(
    actor: AuthUser,
    shopId?: string,
  ): Promise<{ buyerId?: string; shopId?: string }> {
    const viewScope = resolvePermissionScope(
      actor.roles,
      Permission.VIEW_TRANSACT,
    );
    if (viewScope === PermissionScope.ALL) {
      return { shopId };
    }
    if (viewScope === PermissionScope.SHOP) {
      const shop = await this.shopsRepo.findByOwnerId(actor.id);
      if (!shop) throw new ForbiddenActionException();
      return { shopId: shop.id };
    }
    if (viewScope === PermissionScope.SELF) {
      return { buyerId: actor.id };
    }
    throw new ForbiddenActionException();
  }

  private assertCanView(actor: AuthUser): void {
    if (
      resolvePermissionScope(actor.roles, Permission.VIEW_TRANSACT) ===
      PermissionScope.NONE
    ) {
      throw new ForbiddenActionException();
    }
  }

  private assertCanExport(actor: AuthUser): void {
    if (
      resolvePermissionScope(actor.roles, Permission.EXPORT_REPORT) ===
      PermissionScope.NONE
    ) {
      throw new ForbiddenActionException();
    }
  }

  private toCsv(rows: TxRow[]): string {
    const header = [
      'type',
      'id',
      'shopId',
      'buyerId',
      'amount',
      'currency',
      'status',
      'occurredAt',
      'ref',
    ];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.type,
          r.id,
          r.shopId ?? '',
          r.buyerId ?? '',
          r.amount,
          r.currency,
          r.status,
          r.occurredAt,
          r.ref ?? '',
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      );
    }
    return lines.join('\n');
  }
}
