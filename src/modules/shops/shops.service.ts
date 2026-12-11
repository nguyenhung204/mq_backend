import { Injectable } from '@nestjs/common';
import { NotificationType } from '../../common/constants/notification-type';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { ShopStatus } from '../../common/constants/shop-status';
import {
  ForbiddenActionException,
  InvalidShopImageException,
  ShopAlreadyExistsException,
  ShopNameTakenException,
  ShopNotEligibleException,
  ShopNotFoundException,
  TaxIdTakenException,
  WalletPinInvalidException,
  WalletPinRequiredException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { resolvePermissionScope } from '../../common/rbac/role-permission.matrix';
import { PasswordService } from '../auth/password.service';
import { NotificationCenter } from '../notifications/notification-center.service';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { UsersService } from '../users/users.service';
import { Shop } from './entities/shop.entity';
import {
  ShopBrandingImageService,
  ShopBrandingKind,
} from './shop-branding-image.service';
import { ShopDocumentService } from './shop-document.service';
import { ShopsRepository } from './shops.repository';

export interface ShopApplyInput {
  name: string;
  taxId: string;
  countryCode: string;
  bankName: string;
  accountNumber: string;
  accountName: string;
  qrUrl?: string | null;
}

export type ShopBankInfo = {
  bankName: string;
  accountNumber: string;
  accountName: string;
  qrUrl?: string | null;
};

@Injectable()
export class ShopsService {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly shopDocumentService: ShopDocumentService,
    private readonly shopBrandingImageService: ShopBrandingImageService,
    private readonly usersService: UsersService,
    private readonly notificationCenter: NotificationCenter,
    private readonly audit: AuditLogger,
    private readonly password: PasswordService,
    private readonly attempts: AttemptLimiterService,
  ) {}

  async apply(
    ownerId: string,
    ownerRoles: UserRole[],
    input: ShopApplyInput,
    document: Express.Multer.File | undefined,
  ) {
    if (!ownerRoles.includes(UserRole.BUYER)) {
      throw new ForbiddenActionException(
        'Only buyers can apply to open a shop',
      );
    }

    const existing = await this.shopsRepository.findByOwnerId(ownerId);
    if (existing && existing.status !== ShopStatus.REJECTED) {
      throw new ShopAlreadyExistsException();
    }
    if (existing?.isSuspended) {
      throw new ShopAlreadyExistsException();
    }

    await this.assertNameAvailable(input.name, existing?.id);
    await this.assertTaxIdAvailable(
      input.taxId,
      input.countryCode,
      existing?.id,
    );

    const documentUrl = await this.shopDocumentService.upload(
      ownerId,
      document,
    );

    const qrUrl = input.qrUrl?.trim() || null;
    this.assertOwnQrUrl(existing?.id ?? null, qrUrl, existing?.bankInfo?.qrUrl);

    const bankInfo: ShopBankInfo = {
      bankName: input.bankName.trim(),
      accountNumber: input.accountNumber.trim(),
      accountName: input.accountName.trim(),
      qrUrl,
    };

    const shop = existing
      ? await this.resubmit(existing, input, documentUrl, bankInfo)
      : await this.shopsRepository.insert({
          ownerId,
          name: input.name,
          taxId: input.taxId,
          countryCode: input.countryCode,
          documentUrl,
          bankInfo,
        });

    await this.notifyAdmins(shop);

    this.audit.info({
      action: 'shop.apply',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'shop',
      resourceId: shop.id,
      meta: { resubmission: Boolean(existing) },
    });

    const owner = await this.usersService.findById(shop.ownerId);
    return {
      message: 'Shop application submitted successfully',
      data: this.toShopView(shop, owner),
    };
  }

  async getMyShop(ownerId: string) {
    const shop = await this.shopsRepository.findByOwnerId(ownerId);
    if (!shop) {
      throw new ShopNotFoundException();
    }
    const owner = await this.usersService.findById(shop.ownerId);
    return {
      message: 'Shop retrieved successfully',
      data: this.toShopView(shop, owner),
    };
  }

  /**
   * Public storefront card — APPROVED + not suspended only.
   * Exposes contactEmail for buyer inquiries; does not expose taxId,
   * documentUrl, ownerId, or internal flags.
   */
  async getStorefront(shopId: string) {
    const shop = await this.shopsRepository.findById(shopId);
    if (
      !shop ||
      shop.status !== ShopStatus.APPROVED ||
      shop.isSuspended ||
      shop.violationFlag
    ) {
      throw new ShopNotFoundException();
    }
    const owner = await this.usersService.findById(shop.ownerId);
    return {
      message: 'Shop retrieved successfully',
      data: this.toStorefrontView(shop, owner?.email ?? null),
    };
  }

  /**
   * Buyer checkout helper — bank profile only (no tax) for APPROVED shops.
   * Readable by any authenticated user (checkout shows it before an order
   * exists); N6 protection is the PIN on bank-info and QR changes.
   */
  async getPaymentProfile(shopId: string) {
    const shop = await this.shopsRepository.findById(shopId);
    if (
      !shop ||
      shop.status !== ShopStatus.APPROVED ||
      shop.isSuspended ||
      shop.violationFlag
    ) {
      throw new ShopNotFoundException();
    }
    const bank = shop.bankInfo;
    return {
      message: 'Shop payment profile retrieved successfully',
      data: {
        shopId: shop.id,
        shopName: shop.name,
        bankName: bank?.bankName ?? null,
        accountNumber: bank?.accountNumber ?? null,
        accountName: bank?.accountName ?? null,
        qrUrl: bank?.qrUrl ?? null,
      },
    };
  }

  toStorefrontView(shop: Shop, contactEmail: string | null = null) {
    return {
      id: shop.id,
      name: shop.name,
      logoUrl: shop.logoUrl,
      bannerUrl: shop.bannerUrl,
      countryCode: shop.countryCode,
      contactEmail,
    };
  }

  async updateLogo(
    ownerId: string,
    ownerRoles: UserRole[],
    file: Express.Multer.File | undefined,
  ) {
    return this.updateBranding(ownerId, ownerRoles, 'logo', file);
  }

  async updateBanner(
    ownerId: string,
    ownerRoles: UserRole[],
    file: Express.Multer.File | undefined,
  ) {
    return this.updateBranding(ownerId, ownerRoles, 'banner', file);
  }

  async updatePaymentQr(
    ownerId: string,
    ownerRoles: UserRole[],
    file: Express.Multer.File | undefined,
    pin: string,
  ) {
    const found = await this.assertEligibleShop(ownerId, ownerRoles);
    // N6/M-1: replacing the payment QR redirects buyers' transfers, same as bank info.
    await this.assertWalletPin(ownerId, pin);
    const url = await this.shopBrandingImageService.upload(found.id, 'qr', file);
    // read again: saving the row from before a slow upload would undo changes made meanwhile (e.g. a suspension)
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const previousUrl = shop.bankInfo?.qrUrl ?? null;

    shop.bankInfo = {
      bankName: shop.bankInfo?.bankName ?? '',
      accountNumber: shop.bankInfo?.accountNumber ?? '',
      accountName: shop.bankInfo?.accountName ?? '',
      qrUrl: url,
    };

    const saved = await this.shopsRepository.save(shop);
    await this.shopBrandingImageService.deleteByUrl(previousUrl, shop.id, 'qr');

    this.audit.info({
      action: 'shop.payment_qr.update',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'shop',
      resourceId: saved.id,
      meta: { url, pinVerified: true, changed: ['qrUrl'] },
    });

    return {
      message: 'Shop payment QR updated successfully',
      data: this.toShopView(
        saved,
        await this.usersService.findById(saved.ownerId),
      ),
    };
  }

  toShopView(shop: Shop, owner?: { fullName: string | null; email: string } | null) {
    return {
      id: shop.id,
      ownerId: shop.ownerId,
      ownerName: owner?.fullName ?? null,
      ownerEmail: owner?.email ?? null,
      name: shop.name,
      taxId: shop.taxId,
      countryCode: shop.countryCode,
      documentUrl: shop.documentUrl,
      logoUrl: shop.logoUrl,
      bannerUrl: shop.bannerUrl,
      status: shop.status,
      rejectionReason: shop.rejectionReason,
      violationFlag: shop.violationFlag,
      isSuspended: shop.isSuspended,
      contactAdminRequired: shop.violationFlag,
      bankInfo: shop.bankInfo,
      createdAt: shop.createdAt,
      updatedAt: shop.updatedAt,
    };
  }

  private async updateBranding(
    ownerId: string,
    ownerRoles: UserRole[],
    kind: Exclude<ShopBrandingKind, 'qr'>,
    file: Express.Multer.File | undefined,
  ) {
    const found = await this.assertEligibleShop(ownerId, ownerRoles);
    const url = await this.shopBrandingImageService.upload(
      found.id,
      kind,
      file,
    );
    // read again: saving the row from before a slow upload would undo changes made meanwhile (e.g. a suspension)
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    const previousUrl = kind === 'logo' ? shop.logoUrl : shop.bannerUrl;

    if (kind === 'logo') {
      shop.logoUrl = url;
    } else {
      shop.bannerUrl = url;
    }

    const saved = await this.shopsRepository.save(shop);
    await this.shopBrandingImageService.deleteByUrl(previousUrl, shop.id, kind);

    this.audit.info({
      action: kind === 'logo' ? 'shop.logo.update' : 'shop.banner.update',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'shop',
      resourceId: saved.id,
      meta: { url },
    });

    return {
      message:
        kind === 'logo'
          ? 'Shop logo updated successfully'
          : 'Shop banner updated successfully',
      data: this.toShopView(saved, await this.usersService.findById(saved.ownerId)),
    };
  }

  private async assertWalletPin(userId: string, pin: string): Promise<void> {
    const user = await this.usersService.findByIdOrFail(userId);
    if (!user.walletPinHash) throw new WalletPinRequiredException();
    const attempt = await this.attempts.begin('wallet-pin', userId);
    const ok = await this.password.verify(user.walletPinHash, pin);
    await this.attempts.finish('wallet-pin', userId, ok, attempt, {
      actorId: userId,
    });
    if (!ok) throw new WalletPinInvalidException();
  }

  /**
   * P4: a payment QR URL must be one this shop uploaded itself; otherwise a
   * seller could point it at any bucket object (another shop's image, a
   * buyer's payment proof) and have it presigned or deleted later. An
   * unchanged legacy value is tolerated so unrelated edits keep working.
   */
  private assertOwnQrUrl(
    shopId: string | null,
    qrUrl: string | null,
    currentQrUrl?: string | null,
  ): void {
    if (!qrUrl || qrUrl === currentQrUrl) return;
    if (
      !shopId ||
      !this.shopBrandingImageService.isOwnedUrl(shopId, 'qr', qrUrl)
    ) {
      throw new InvalidShopImageException(
        'qrUrl must be a payment QR uploaded for your own shop',
      );
    }
  }

  private async assertEligibleShop(
    ownerId: string,
    ownerRoles: UserRole[],
  ): Promise<Shop> {
    if (!ownerRoles.includes(UserRole.SELLER)) {
      throw new ShopNotEligibleException(
        'Only sellers with an approved shop can update shop settings',
      );
    }

    const shop = await this.shopsRepository.findByOwnerId(ownerId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }

    return shop;
  }

  private async resubmit(
    shop: Shop,
    input: ShopApplyInput,
    documentUrl: string,
    bankInfo: ShopBankInfo,
  ): Promise<Shop> {
    const previousDocumentUrl = shop.documentUrl;

    shop.name = input.name;
    shop.taxId = input.taxId;
    shop.countryCode = input.countryCode.toUpperCase();
    shop.documentUrl = documentUrl;
    shop.bankInfo = bankInfo;
    shop.status = ShopStatus.PENDING;
    shop.rejectionReason = null;

    const saved = await this.shopsRepository.save(shop);
    await this.shopDocumentService.deleteByUrl(previousDocumentUrl);
    return saved;
  }

  private async assertNameAvailable(
    name: string,
    ownShopId?: string,
  ): Promise<void> {
    const found = await this.shopsRepository.findByName(name);
    if (found && found.id !== ownShopId) {
      throw new ShopNameTakenException();
    }
  }

  private async assertTaxIdAvailable(
    taxId: string,
    countryCode: string,
    ownShopId?: string,
  ): Promise<void> {
    const found = await this.shopsRepository.findByTaxIdAndCountry(
      taxId,
      countryCode,
    );
    if (found && found.id !== ownShopId) {
      throw new TaxIdTakenException(countryCode.toUpperCase());
    }
  }

  private async notifyAdmins(shop: Shop): Promise<void> {
    await this.notificationCenter.dispatch({
      type: NotificationType.SHOP_APPLICATION_NEW,
      meta: { shopId: shop.id },
      context: {
        shopId: shop.id,
        title: 'New shop application',
        body: `Shop "${shop.name}" is pending review`,
      },
    });
  }

  async updateBankInfo(
    ownerId: string,
    ownerRoles: UserRole[],
    input: {
      bankName: string;
      accountNumber: string;
      accountName: string;
      qrUrl?: string | null;
      pin: string;
    },
  ) {
    const shop = await this.assertEligibleShop(ownerId, ownerRoles);
    // N6: changing the payout destination needs the wallet PIN (re-auth).
    await this.assertWalletPin(ownerId, input.pin);

    const previous = shop.bankInfo;
    const nextQrUrl =
      input.qrUrl === undefined
        ? (previous?.qrUrl ?? null)
        : input.qrUrl?.trim() || null;
    this.assertOwnQrUrl(shop.id, nextQrUrl, previous?.qrUrl);

    shop.bankInfo = {
      bankName: input.bankName.trim(),
      accountNumber: input.accountNumber.trim(),
      accountName: input.accountName.trim(),
      qrUrl: nextQrUrl,
    };

    const saved = await this.shopsRepository.save(shop);

    this.audit.info({
      action: 'shop.bank_info.update',
      outcome: 'success',
      actorId: ownerId,
      resourceType: 'shop',
      resourceId: saved.id,
      meta: {
        pinVerified: true,
        changed: (['bankName', 'accountNumber', 'accountName', 'qrUrl'] as const)
          .filter((k) => (previous?.[k] ?? null) !== (shop.bankInfo?.[k] ?? null)),
      },
    });

    return {
      message: 'Bank info updated successfully',
      data: this.toShopView(saved, await this.usersService.findById(saved.ownerId)),
    };
  }

  /**
   * Resolve shop for inventory actors:
   * - Staff (user.shopId) → that shop
   * - Seller owner → shops.owner_id
   */
  /** True for the owner whatever the shop's status (suspended and not yet approved included). */
  async isShopOwner(userId: string, shopId: string): Promise<boolean> {
    return (await this.shopsRepository.findByOwnerId(userId))?.id === shopId;
  }

  /** N1: the shop a bound staff account is confined to (null = platform-wide); see UsersService.resolveStaffBoundShopId. */
  resolveStaffBoundShopId(actorId: string, actorRoles: UserRole[]): Promise<string | null> {
    return this.usersService.resolveStaffBoundShopId(actorId, actorRoles);
  }

  async resolveShopForInventoryActor(actorId: string): Promise<Shop> {
    const user = await this.usersService.findById(actorId);
    if (user?.shopId) {
      const shop = await this.shopsRepository.findById(user.shopId);
      if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
        throw new ShopNotEligibleException();
      }
      return shop;
    }

    const shop = await this.shopsRepository.findByOwnerId(actorId);
    if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotEligibleException();
    }
    return shop;
  }

  /**
   * Resolve shop for inventory with ALL-scope support.
   * - Scope ALL (WAREHOUSE/ADMIN/SUPER_ADMIN): may specify any shopId via param.
   *   If no shopId param provided, falls back to user.shopId (WAREHOUSE default shop).
   *   N1: a staff account BOUND to a shop (users.shop_id) is confined to it: the param is ignored, like SELLER.
   * - Scope SHOP (SELLER): ignores requestedShopId, uses own shop.
   */
  async resolveShopForInventory(
    actorId: string,
    actorRoles: UserRole[],
    requestedShopId?: string | null,
  ): Promise<Shop> {
    const permScope = resolvePermissionScope(actorRoles, Permission.VIEW_INVENTORY);
    if (permScope === PermissionScope.NONE) {
      throw new ShopNotEligibleException('No inventory access');
    }

    // N1: bound staff ignore a requested shopId (like SELLER) and fall through to their own shop
    if (
      permScope === PermissionScope.ALL &&
      requestedShopId &&
      !(await this.usersService.resolveStaffBoundShopId(actorId, actorRoles))
    ) {
      const shop = await this.shopsRepository.findById(requestedShopId);
      if (!shop || shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
        throw new ShopNotEligibleException('Shop not available');
      }
      return shop;
    }

    // Fallback: resolve actor's own shop
    return this.resolveShopForInventoryActor(actorId);
  }
}
