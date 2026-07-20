import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  AdminReviewTicketRecord,
  MemoryStore,
  ShopAuditAction,
  ShopRecord,
  ShopStatus,
} from '../../infra/memory/memory.store';
import { ShopPrismaStore } from './persistence/shop-prisma.store';

@Injectable()
export class ShopRepository {
  constructor(
    private readonly store: MemoryStore,
    @Optional() private readonly prismaStore?: ShopPrismaStore,
  ) {}

  private usePrisma(): boolean {
    return this.prismaStore?.active() === true;
  }

  private hydrate(shop: ShopRecord): ShopRecord {
    this.store.shops.set(shop.id, shop);
    this.store.shopsByOwner.set(shop.ownerId, shop.id);
    return shop;
  }

  findById(id: string): ShopRecord | null {
    return this.store.shops.get(id) ?? null;
  }

  findByOwner(ownerId: string): ShopRecord | null {
    const id = this.store.shopsByOwner.get(ownerId);
    if (!id) return null;
    return this.store.shops.get(id) ?? null;
  }

  /** Memory-first; hydrate from Prisma on miss when mode=prisma. */
  async resolveById(id: string): Promise<ShopRecord | null> {
    const cached = this.findById(id);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const row = await this.prismaStore!.findById(id);
    return row ? this.hydrate(row) : null;
  }

  async resolveByOwner(ownerId: string): Promise<ShopRecord | null> {
    const cached = this.findByOwner(ownerId);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const row = await this.prismaStore!.findByOwner(ownerId);
    return row ? this.hydrate(row) : null;
  }

  findByNameNormalized(nameNormalized: string, excludeId?: string): ShopRecord | null {
    for (const shop of this.store.shops.values()) {
      if (shop.nameNormalized === nameNormalized && shop.id !== excludeId) return shop;
    }
    return null;
  }

  async resolveByNameNormalized(
    nameNormalized: string,
    excludeId?: string,
  ): Promise<ShopRecord | null> {
    const cached = this.findByNameNormalized(nameNormalized, excludeId);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const row = await this.prismaStore!.findByNameNormalized(nameNormalized, excludeId);
    return row ? this.hydrate(row) : null;
  }

  findByCountryTax(
    countryCode: string,
    taxId: string,
    excludeId?: string,
  ): ShopRecord | null {
    for (const shop of this.store.shops.values()) {
      if (
        shop.countryCode === countryCode &&
        shop.taxId === taxId &&
        shop.id !== excludeId
      ) {
        return shop;
      }
    }
    return null;
  }

  async resolveByCountryTax(
    countryCode: string,
    taxId: string,
    excludeId?: string,
  ): Promise<ShopRecord | null> {
    const cached = this.findByCountryTax(countryCode, taxId, excludeId);
    if (cached) return cached;
    if (!this.usePrisma()) return null;
    const row = await this.prismaStore!.findByCountryTax(countryCode, taxId, excludeId);
    return row ? this.hydrate(row) : null;
  }

  async create(
    input: Omit<ShopRecord, 'id' | 'createdAt' | 'updatedAt' | 'version'>,
  ): Promise<ShopRecord> {
    const now = new Date();
    const shop: ShopRecord = {
      ...input,
      id: randomUUID(),
      version: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.hydrate(shop);
    if (this.usePrisma()) {
      const saved = await this.prismaStore!.upsertShop(shop);
      return this.hydrate(saved);
    }
    return shop;
  }

  async update(
    shopId: string,
    patch: Partial<ShopRecord>,
    expectedVersion?: number,
  ): Promise<ShopRecord> {
    if (this.usePrisma()) {
      const saved = await this.prismaStore!.updateShop(shopId, patch, expectedVersion);
      return this.hydrate(saved);
    }
    const shop = this.store.shops.get(shopId);
    if (!shop) throw new Error('SHOP_NOT_FOUND');
    if (expectedVersion !== undefined && shop.version !== expectedVersion) {
      throw new Error('VERSION_CONFLICT');
    }
    Object.assign(shop, patch, {
      version: shop.version + 1,
      updatedAt: new Date(),
    });
    return shop;
  }

  list(status?: ShopStatus, page = 1, pageSize = 20) {
    let items = [...this.store.shops.values()];
    if (status) items = items.filter((s) => s.status === status);
    items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const start = (page - 1) * pageSize;
    return { items: items.slice(start, start + pageSize), total: items.length };
  }

  async resolveList(status?: ShopStatus, page = 1, pageSize = 20) {
    if (this.usePrisma()) {
      const { items, total } = await this.prismaStore!.list(status, page, pageSize);
      for (const s of items) this.hydrate(s);
      return { items, total };
    }
    return this.list(status, page, pageSize);
  }

  openTicket(
    shopId: string,
    type: AdminReviewTicketRecord['type'],
  ): AdminReviewTicketRecord {
    for (const t of this.store.reviewTickets.values()) {
      if (t.shopId === shopId && t.status === 'OPEN' && t.type === type) return t;
    }
    const ticket: AdminReviewTicketRecord = {
      id: randomUUID(),
      shopId,
      type,
      status: 'OPEN',
      openedAt: new Date(),
      closedAt: null,
      lastReminderAt: null,
    };
    this.store.reviewTickets.set(ticket.id, ticket);
    if (this.usePrisma()) {
      void this.prismaStore!.upsertTicket(ticket).catch(() => undefined);
    }
    return ticket;
  }

  closeOpenTickets(shopId: string): void {
    for (const t of this.store.reviewTickets.values()) {
      if (t.shopId === shopId && t.status === 'OPEN') {
        t.status = 'CLOSED';
        t.closedAt = new Date();
        if (this.usePrisma()) {
          void this.prismaStore!.upsertTicket(t).catch(() => undefined);
        }
      }
    }
  }

  listOpenTickets(type?: AdminReviewTicketRecord['type']) {
    return [...this.store.reviewTickets.values()].filter(
      (t) => t.status === 'OPEN' && (!type || t.type === type),
    );
  }

  appendAudit(input: {
    shopId: string;
    action: ShopAuditAction;
    actorId: string;
    priorStatus: ShopStatus | null;
    newStatus: ShopStatus;
    reason?: string | null;
  }) {
    const row = {
      id: randomUUID(),
      shopId: input.shopId,
      action: input.action,
      actorId: input.actorId,
      priorStatus: input.priorStatus,
      newStatus: input.newStatus,
      reason: input.reason ?? null,
      outcome: 'SUCCESS' as const,
      createdAt: new Date(),
    };
    this.store.shopAudits.push(row);
    if (this.usePrisma()) {
      void this.prismaStore!.appendAudit(row).catch(() => undefined);
    }
  }

  emit(name: string, payload: unknown): void {
    this.store.events.push({ name, payload });
  }

  get storeRef(): MemoryStore {
    return this.store;
  }
}
