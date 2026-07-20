import { Injectable } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ShopRecord, ShopStatus } from '../../../infra/memory/memory.store';
import { usePrismaPersistence } from '../../../infra/persistence/use-prisma';
import { PrismaService } from '../../../prisma/prisma.service';

function mapShop(row: {
  id: string;
  ownerId: string;
  name: string;
  nameNormalized: string;
  taxId: string;
  countryCode: string;
  documentUrl: string;
  documentMime: string | null;
  status: string;
  rejectionReason: string | null;
  violationFlag: boolean;
  isSuspended: boolean;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  approvedAt: Date | null;
  rejectedAt: Date | null;
}): ShopRecord {
  return {
    id: row.id,
    ownerId: row.ownerId,
    name: row.name,
    nameNormalized: row.nameNormalized,
    taxId: row.taxId,
    countryCode: row.countryCode,
    documentUrl: row.documentUrl,
    documentMime: row.documentMime,
    status: row.status as ShopStatus,
    rejectionReason: row.rejectionReason,
    violationFlag: row.violationFlag,
    isSuspended: row.isSuspended,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    approvedAt: row.approvedAt,
    rejectedAt: row.rejectedAt,
  };
}

@Injectable()
export class ShopPrismaStore {
  constructor(private readonly prisma: PrismaService) {}

  active(): boolean {
    return usePrismaPersistence(this.prisma);
  }

  private client(): PrismaClient {
    const c = this.prisma.clientOrNull;
    if (!c) throw new Error('PRISMA_NOT_CONNECTED');
    return c;
  }

  async upsertShop(shop: ShopRecord): Promise<ShopRecord> {
    const db = this.client();
    const row = await db.shop.upsert({
      where: { id: shop.id },
      create: {
        id: shop.id,
        ownerId: shop.ownerId,
        name: shop.name,
        nameNormalized: shop.nameNormalized,
        taxId: shop.taxId,
        countryCode: shop.countryCode,
        documentUrl: shop.documentUrl,
        documentMime: shop.documentMime,
        status: shop.status,
        rejectionReason: shop.rejectionReason,
        violationFlag: shop.violationFlag,
        isSuspended: shop.isSuspended,
        version: shop.version,
        createdAt: shop.createdAt,
        updatedAt: shop.updatedAt,
        approvedAt: shop.approvedAt,
        rejectedAt: shop.rejectedAt,
      },
      update: {
        name: shop.name,
        nameNormalized: shop.nameNormalized,
        taxId: shop.taxId,
        countryCode: shop.countryCode,
        documentUrl: shop.documentUrl,
        documentMime: shop.documentMime,
        status: shop.status,
        rejectionReason: shop.rejectionReason,
        violationFlag: shop.violationFlag,
        isSuspended: shop.isSuspended,
        version: shop.version,
        updatedAt: shop.updatedAt,
        approvedAt: shop.approvedAt,
        rejectedAt: shop.rejectedAt,
      },
    });
    return mapShop(row);
  }

  async updateShop(
    shopId: string,
    patch: Partial<ShopRecord>,
    expectedVersion?: number,
  ): Promise<ShopRecord> {
    const db = this.client();
    const current = await db.shop.findUnique({ where: { id: shopId } });
    if (!current) throw new Error('SHOP_NOT_FOUND');
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new Error('VERSION_CONFLICT');
    }
    const nextVersion = current.version + 1;
    const updated = await db.shop.updateMany({
      where: {
        id: shopId,
        ...(expectedVersion !== undefined ? { version: expectedVersion } : {}),
      },
      data: {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.nameNormalized !== undefined ? { nameNormalized: patch.nameNormalized } : {}),
        ...(patch.taxId !== undefined ? { taxId: patch.taxId } : {}),
        ...(patch.countryCode !== undefined ? { countryCode: patch.countryCode } : {}),
        ...(patch.documentUrl !== undefined ? { documentUrl: patch.documentUrl } : {}),
        ...(patch.documentMime !== undefined ? { documentMime: patch.documentMime } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.rejectionReason !== undefined ? { rejectionReason: patch.rejectionReason } : {}),
        ...(patch.violationFlag !== undefined ? { violationFlag: patch.violationFlag } : {}),
        ...(patch.isSuspended !== undefined ? { isSuspended: patch.isSuspended } : {}),
        ...(patch.approvedAt !== undefined ? { approvedAt: patch.approvedAt } : {}),
        ...(patch.rejectedAt !== undefined ? { rejectedAt: patch.rejectedAt } : {}),
        version: nextVersion,
        updatedAt: new Date(),
      },
    });
    if (updated.count !== 1) throw new Error('VERSION_CONFLICT');
    const row = await db.shop.findUniqueOrThrow({ where: { id: shopId } });
    return mapShop(row);
  }

  async findById(id: string): Promise<ShopRecord | null> {
    const row = await this.client().shop.findUnique({ where: { id } });
    return row ? mapShop(row) : null;
  }

  async findByOwner(ownerId: string): Promise<ShopRecord | null> {
    const row = await this.client().shop.findFirst({ where: { ownerId } });
    return row ? mapShop(row) : null;
  }

  async findByNameNormalized(
    nameNormalized: string,
    excludeId?: string,
  ): Promise<ShopRecord | null> {
    const row = await this.client().shop.findFirst({
      where: {
        nameNormalized,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    return row ? mapShop(row) : null;
  }

  async findByCountryTax(
    countryCode: string,
    taxId: string,
    excludeId?: string,
  ): Promise<ShopRecord | null> {
    const row = await this.client().shop.findFirst({
      where: {
        countryCode,
        taxId,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
    });
    return row ? mapShop(row) : null;
  }

  async list(
    status?: ShopStatus,
    page = 1,
    pageSize = 20,
  ): Promise<{ items: ShopRecord[]; total: number }> {
    const where = status ? { status } : {};
    const db = this.client();
    const [total, rows] = await Promise.all([
      db.shop.count({ where }),
      db.shop.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
    ]);
    return { items: rows.map(mapShop), total };
  }

  async upsertTicket(ticket: {
    id: string;
    shopId: string;
    type: 'NEW_APPLICATION' | 'VIOLATION';
    status: 'OPEN' | 'CLOSED';
    openedAt: Date;
    closedAt: Date | null;
    lastReminderAt: Date | null;
  }): Promise<void> {
    await this.client().adminReviewTicket.upsert({
      where: { id: ticket.id },
      create: {
        id: ticket.id,
        shopId: ticket.shopId,
        type: ticket.type,
        status: ticket.status,
        openedAt: ticket.openedAt,
        closedAt: ticket.closedAt,
        lastReminderAt: ticket.lastReminderAt,
      },
      update: {
        status: ticket.status,
        closedAt: ticket.closedAt,
        lastReminderAt: ticket.lastReminderAt,
      },
    });
  }

  async appendAudit(row: {
    id: string;
    shopId: string;
    action: string;
    actorId: string;
    priorStatus: ShopStatus | null;
    newStatus: ShopStatus;
    reason: string | null;
    outcome: 'SUCCESS' | 'FAILURE';
    createdAt: Date;
  }): Promise<void> {
    await this.client().shopAuditLog.create({
      data: {
        id: row.id,
        shopId: row.shopId,
        action: row.action as 'APPLIED' | 'RESUBMITTED' | 'APPROVED' | 'REJECTED' | 'VIOLATION_LOCKED',
        actorId: row.actorId,
        priorStatus: row.priorStatus,
        newStatus: row.newStatus,
        reason: row.reason,
        outcome: row.outcome,
        createdAt: row.createdAt,
      },
    });
  }
}
