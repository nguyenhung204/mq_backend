import { Injectable, NotFoundException } from '@nestjs/common';
import { StorageService } from '../../common/storage/storage.service';
import {
  badRequest,
  conflict,
  forbidden,
} from '../../common/errors/http.exceptions';
import { SessionService } from '../auth/session.service';
import { UsersService } from '../users/users.service';
import { normalizeShopName } from './dto/shop-apply.dto';
import { assertRejectionReason } from './dto/reject-shop.dto';
import { ShopNotificationService } from './shop-notification.service';
import { ShopRepository } from './shop.repository';
import { ShopRecord } from '../../infra/memory/memory.store';

@Injectable()
export class ShopService {
  constructor(
    private readonly repo: ShopRepository,
    private readonly storage: StorageService,
    private readonly sessions: SessionService,
    private readonly users: UsersService,
    private readonly notify: ShopNotificationService,
  ) {}

  private requireBuyer(userId: string): void {
    const roles = this.sessions.rolesOf(userId);
    if (!roles.includes('BUYER')) {
      throw forbidden('BUYER_REQUIRED', 'Only BUYER accounts can apply for a shop');
    }
  }

  private toPublic(shop: ShopRecord) {
    return {
      id: shop.id,
      ownerId: shop.ownerId,
      name: shop.name,
      taxId: shop.taxId,
      countryCode: shop.countryCode,
      documentUrl: shop.documentUrl,
      status: shop.status,
      rejectionReason: shop.rejectionReason,
      violationFlag: shop.violationFlag,
      isSuspended: shop.isSuspended,
      contactAdminRequired: shop.violationFlag === true,
      version: shop.version,
      createdAt: shop.createdAt,
      updatedAt: shop.updatedAt,
      approvedAt: shop.approvedAt,
      rejectedAt: shop.rejectedAt,
    };
  }

  async getMine(userId: string) {
    const shop = await this.repo.resolveByOwner(userId);
    if (!shop) throw new NotFoundException({ code: 'SHOP_NOT_FOUND', message: 'No shop found' });
    return this.toPublic(shop);
  }

  async apply(input: {
    ownerId: string;
    name: string;
    taxId: string;
    countryCode: string;
    document: { filename: string; mime: string; buffer: Buffer };
  }) {
    this.requireBuyer(input.ownerId);

    const name = input.name.trim();
    if (name.length < 2 || name.length > 100) {
      throw badRequest('NAME_INVALID', 'Shop name must be 2–100 characters');
    }
    if (!/^[0-9]{1,15}$/.test(input.taxId)) {
      throw badRequest('TAX_ID_INVALID', 'Tax ID must be 1–15 digits');
    }
    const countryCode = input.countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      throw badRequest('COUNTRY_INVALID', 'countryCode must be ISO alpha-2');
    }

    const nameNormalized = normalizeShopName(name);
    const existing = await this.repo.resolveByOwner(input.ownerId);

    if (existing && (existing.status === 'PENDING' || existing.status === 'APPROVED')) {
      throw conflict('ONE_SHOP_ONLY', 'You already have a PENDING or APPROVED shop');
    }

    if (await this.repo.resolveByNameNormalized(nameNormalized, existing?.id)) {
      throw conflict('SHOP_NAME_EXISTS', 'Shop name already exists');
    }
    if (await this.repo.resolveByCountryTax(countryCode, input.taxId, existing?.id)) {
      throw conflict(
        'TAX_ID_EXISTS',
        `Tax ID already registered for country ${countryCode}`,
      );
    }

    const uploaded = await this.storage.uploadShopDocument({
      ownerId: input.ownerId,
      filename: input.document.filename,
      mime: input.document.mime,
      buffer: input.document.buffer,
    });

    let shop: ShopRecord;
    let action: 'APPLIED' | 'RESUBMITTED';

    if (existing && existing.status === 'REJECTED') {
      shop = await this.repo.update(existing.id, {
        name,
        nameNormalized,
        taxId: input.taxId,
        countryCode,
        documentUrl: uploaded.url,
        documentMime: uploaded.mime,
        status: 'PENDING',
        rejectionReason: null,
        violationFlag: false,
        isSuspended: false,
        rejectedAt: null,
        approvedAt: null,
      });
      action = 'RESUBMITTED';
    } else {
      shop = await this.repo.create({
        ownerId: input.ownerId,
        name,
        nameNormalized,
        taxId: input.taxId,
        countryCode,
        documentUrl: uploaded.url,
        documentMime: uploaded.mime,
        status: 'PENDING',
        rejectionReason: null,
        violationFlag: false,
        isSuspended: false,
        approvedAt: null,
        rejectedAt: null,
      });
      action = 'APPLIED';
    }

    this.repo.openTicket(shop.id, 'NEW_APPLICATION');
    this.repo.appendAudit({
      shopId: shop.id,
      action,
      actorId: input.ownerId,
      priorStatus: existing?.status ?? null,
      newStatus: 'PENDING',
    });
    this.repo.emit('shop.application.submitted', {
      shopId: shop.id,
      ownerId: input.ownerId,
      resubmit: action === 'RESUBMITTED',
    });
    await this.notify.notifyAdminNewApplication(shop.id, shop.name);

    return this.toPublic(shop);
  }

  async listAdmin(status?: 'PENDING' | 'APPROVED' | 'REJECTED', page = 1, pageSize = 20) {
    const { items, total } = await this.repo.resolveList(status, page, pageSize);
    return { items: items.map((s) => this.toPublic(s)), page, pageSize, total };
  }

  async getAdmin(shopId: string) {
    const shop = await this.repo.resolveById(shopId);
    if (!shop) throw new NotFoundException({ code: 'SHOP_NOT_FOUND', message: 'Shop not found' });
    return this.toPublic(shop);
  }

  async approve(actorId: string, shopId: string) {
    const shop = await this.repo.resolveById(shopId);
    if (!shop) throw new NotFoundException({ code: 'SHOP_NOT_FOUND', message: 'Shop not found' });
    if (shop.status !== 'PENDING') {
      throw conflict('SHOP_NOT_PENDING', 'Shop is not PENDING');
    }

    const version = shop.version;
    try {
      // Atomic: APPROVED + SELLER grant
      const updated = await this.repo.update(
        shopId,
        {
          status: 'APPROVED',
          approvedAt: new Date(),
          rejectedAt: null,
          rejectionReason: null,
          violationFlag: false,
          isSuspended: false,
        },
        version,
      );
      await this.users.grantRole(shop.ownerId, 'SELLER');
      this.repo.closeOpenTickets(shopId);
      this.repo.appendAudit({
        shopId,
        action: 'APPROVED',
        actorId,
        priorStatus: 'PENDING',
        newStatus: 'APPROVED',
      });
      this.repo.emit('shop.approved', { shopId, ownerId: shop.ownerId, actorId });

      const owner = await this.users.getMeResolved(shop.ownerId);
      await this.notify.notifyOwnerApproved({
        ownerId: shop.ownerId,
        email: owner.email,
        shopId,
      });
      return this.toPublic(updated);
    } catch (e) {
      if ((e as Error).message === 'VERSION_CONFLICT') {
        throw conflict('CONCURRENT_UPDATE', 'Shop was already reviewed');
      }
      throw e;
    }
  }

  async reject(actorId: string, shopId: string, reasonRaw: string) {
    let reason: string;
    try {
      reason = assertRejectionReason(reasonRaw);
    } catch (e) {
      const code = (e as Error & { code?: string }).code;
      if (code === 'REASON_REQUIRED') {
        throw badRequest('REASON_REQUIRED', 'Rejection reason is required');
      }
      throw badRequest('REASON_TOO_LONG', 'Rejection reason must be at most 150 characters');
    }

    const shop = await this.repo.resolveById(shopId);
    if (!shop) throw new NotFoundException({ code: 'SHOP_NOT_FOUND', message: 'Shop not found' });
    if (shop.status !== 'PENDING') {
      throw conflict('SHOP_NOT_PENDING', 'Shop is not PENDING');
    }

    try {
      const updated = await this.repo.update(
        shopId,
        {
          status: 'REJECTED',
          rejectionReason: reason,
          rejectedAt: new Date(),
        },
        shop.version,
      );
      this.repo.closeOpenTickets(shopId);
      this.repo.appendAudit({
        shopId,
        action: 'REJECTED',
        actorId,
        priorStatus: 'PENDING',
        newStatus: 'REJECTED',
        reason,
      });
      this.repo.emit('shop.rejected', { shopId, ownerId: shop.ownerId, actorId, reason });
      const owner = await this.users.getMeResolved(shop.ownerId);
      await this.notify.notifyOwnerRejected({
        ownerId: shop.ownerId,
        email: owner.email,
        shopId,
        reason,
      });
      return this.toPublic(updated);
    } catch (e) {
      if ((e as Error).message === 'VERSION_CONFLICT') {
        throw conflict('CONCURRENT_UPDATE', 'Shop was already reviewed');
      }
      throw e;
    }
  }

  async violationLock(actorId: string, shopId: string, reasonRaw?: string) {
    const reason = (reasonRaw ?? 'Policy violation').trim().slice(0, 150) || 'Policy violation';
    const shop = await this.repo.resolveById(shopId);
    if (!shop) throw new NotFoundException({ code: 'SHOP_NOT_FOUND', message: 'Shop not found' });
    if (shop.status !== 'APPROVED') {
      throw conflict('VIOLATION_NOT_ALLOWED', 'Violation lock only applies to APPROVED shops');
    }

    const updated = await this.repo.update(shopId, {
      status: 'REJECTED',
      violationFlag: true,
      isSuspended: true,
      rejectionReason: reason,
      rejectedAt: new Date(),
    });
    this.repo.openTicket(shopId, 'VIOLATION');
    this.repo.appendAudit({
      shopId,
      action: 'VIOLATION_LOCKED',
      actorId,
      priorStatus: 'APPROVED',
      newStatus: 'REJECTED',
      reason,
    });
    this.repo.emit('shop.violation_locked', { shopId, ownerId: shop.ownerId, actorId });
    const owner = await this.users.getMeResolved(shop.ownerId);
    await this.notify.notifyOwnerViolation({
      ownerId: shop.ownerId,
      email: owner.email,
      shopId,
      reason,
    });
    return this.toPublic(updated);
  }
}
