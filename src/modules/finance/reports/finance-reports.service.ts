import { neutraliseFormulaCell } from '../shared/spreadsheet-safe';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomUUID } from 'crypto';
import ExcelJS from 'exceljs';
import { Between, FindOptionsWhere, Repository } from 'typeorm';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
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
import { UsersRepository } from '../../users/users.repository';
import { UsersService } from '../../users/users.service';
import { SellerPayout } from '../entities/seller-payout.entity';
import {
  ExportFinanceReportDto,
  ListFinanceTransactionsQueryDto,
} from '../dto/finance-report.dto';

type TxRow = {
  type: 'ORDER' | 'PAYOUT';
  id: string;
  shopId: string | null;
  shopName: string | null;
  shopOwnerName: string | null;
  buyerId: string | null;
  buyerName: string | null;
  amount: string;
  currency: string;
  status: string;
  occurredAt: string;
  ref: string | null;
};

type TxRowRaw = Omit<
  TxRow,
  'shopName' | 'shopOwnerName' | 'buyerName'
>;

const TX_HEADERS = [
  'type',
  'id',
  'shopId',
  'shopName',
  'shopOwnerName',
  'buyerId',
  'buyerName',
  'amount',
  'currency',
  'status',
  'occurredAt',
  'ref',
] as const;

@Injectable()
export class FinanceReportsService {
  constructor(
    @InjectRepository(Order)
    private readonly orders: Repository<Order>,
    @InjectRepository(SellerPayout)
    private readonly payouts: Repository<SellerPayout>,
    private readonly shopsRepo: ShopsRepository,
    private readonly usersRepo: UsersRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditLogger,
    private readonly usersService: UsersService,
  ) {}

  async list(actor: AuthUser, query: ListFinanceTransactionsQueryDto) {
    this.assertCanView(actor);
    const scope = await this.resolveScope(actor, query.shopId, query.view);
    const type = query.type ?? 'ALL';
    const rows = await this.collect(scope, query.startDate, query.endDate, type);
    rows.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));

    const pagination = normalizePagination(query.page, query.pageSize);
    const start = (pagination.page - 1) * pagination.pageSize;
    const pageItems = await this.enrich(rows.slice(start, start + pagination.pageSize));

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
    const enriched = await this.enrich(rows);

    const body =
      format === 'XLSX'
        ? await this.toXlsxBuffer(enriched)
        : Buffer.from(this.toCsv(enriched), 'utf8');
    const ext = format === 'XLSX' ? 'xlsx' : 'csv';
    const contentType =
      format === 'XLSX'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8';
    const key = `reports/finance/${actor.id}/${randomUUID()}.${ext}`;
    const fileUrl = await this.storage.uploadObject(key, body, contentType);

    this.audit.info({
      action: 'finance.report.export',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'finance_report',
      resourceId: key,
      meta: { format, type, count: enriched.length },
    });

    return {
      message: 'Finance report exported successfully',
      data: { fileUrl, format, rowCount: enriched.length },
    };
  }

  private async collect(
    scope: { buyerId?: string; shopId?: string },
    startDate?: string,
    endDate?: string,
    type: 'ORDER' | 'PAYOUT' | 'ALL' = 'ALL',
  ): Promise<TxRowRaw[]> {
    const rows: TxRowRaw[] = [];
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

  private async enrich(rows: TxRowRaw[]): Promise<TxRow[]> {
    const shopIds = [
      ...new Set(rows.map((r) => r.shopId).filter((id): id is string => !!id)),
    ];
    const shops = await this.shopsRepo.findByIds(shopIds);
    const shopById = new Map(shops.map((s) => [s.id, s]));

    const ownerIds = shops.map((s) => s.ownerId);
    const buyerIds = rows
      .map((r) => r.buyerId)
      .filter((id): id is string => !!id);
    const userIds = [...new Set([...ownerIds, ...buyerIds])];
    const users = await this.usersRepo.findByIds(userIds);
    const userById = new Map(users.map((u) => [u.id, u]));

    return rows.map((r) => {
      const shop = r.shopId ? shopById.get(r.shopId) : undefined;
      const owner = shop ? userById.get(shop.ownerId) : undefined;
      const buyer = r.buyerId ? userById.get(r.buyerId) : undefined;
      return {
        ...r,
        shopName: shop?.name ?? null,
        shopOwnerName: owner?.fullName ?? owner?.email ?? null,
        buyerName: buyer?.fullName ?? buyer?.email ?? null,
      };
    });
  }

  private async resolveScope(
    actor: AuthUser,
    shopId?: string,
    view?: 'buyer' | 'shop',
  ): Promise<{ buyerId?: string; shopId?: string }> {
    const scopes = this.collectGrantedScopes(actor.roles);
    const hasSelf = scopes.has(PermissionScope.SELF);
    const hasShop = scopes.has(PermissionScope.SHOP);
    const hasAll = scopes.has(PermissionScope.ALL);

    if (view === 'buyer') {
      if (!hasSelf && !hasAll) throw new ForbiddenActionException();
      return { buyerId: actor.id };
    }
    // N1: a staff account bound to a shop (users.shop_id) reports on that shop only, whatever shopId it asks for; platform staff / ADMIN keep every shop
    const bound = hasAll ? await this.usersService.resolveStaffBoundShopId(actor.id, actor.roles) : null;
    if (view === 'shop') {
      if (hasAll) return { shopId: bound ?? shopId };
      if (!hasShop) throw new ForbiddenActionException();
      const shop = await this.shopsRepo.findByOwnerId(actor.id);
      if (!shop) throw new ForbiddenActionException();
      return { shopId: shop.id };
    }

    if (hasAll) {
      return { shopId: bound ?? shopId };
    }
    if (hasShop) {
      const shop = await this.shopsRepo.findByOwnerId(actor.id);
      if (!shop) throw new ForbiddenActionException();
      return { shopId: shop.id };
    }
    if (hasSelf) {
      return { buyerId: actor.id };
    }
    throw new ForbiddenActionException();
  }

  private collectGrantedScopes(roles: AuthUser['roles']): Set<PermissionScope> {
    const scopes = new Set<PermissionScope>();
    for (const role of roles) {
      const scope = resolvePermissionScope([role], Permission.VIEW_TRANSACT);
      if (scope !== PermissionScope.NONE) scopes.add(scope);
    }
    return scopes;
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

  private rowValues(r: TxRow): string[] {
    return this.rawRowValues(r).map((v) => neutraliseFormulaCell(String(v)));
  }

  private rawRowValues(r: TxRow): string[] {
    return [
      r.type,
      r.id,
      r.shopId ?? '',
      r.shopName ?? '',
      r.shopOwnerName ?? '',
      r.buyerId ?? '',
      r.buyerName ?? '',
      r.amount.replace(/\.0+$/, ''), // MQ-07: whole money has no ".00"; a legacy fraction is kept
      r.currency,
      r.status,
      r.occurredAt,
      r.ref ?? '',
    ];
  }

  private toCsv(rows: TxRow[]): string {
    const lines = [TX_HEADERS.join(',')];
    for (const r of rows) {
      lines.push(
        this.rowValues(r)
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      );
    }
    return lines.join('\n');
  }

  private async toXlsxBuffer(rows: TxRow[]): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'mq_backend';
    const sheet = workbook.addWorksheet('Transactions', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.addRow([...TX_HEADERS]);
    sheet.getRow(1).font = { bold: true };
    for (const r of rows) {
      sheet.addRow(this.rowValues(r));
    }
    sheet.columns.forEach((col) => {
      col.width = 18;
    });
    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuffer);
  }
}
