import { Injectable } from '@nestjs/common';
import { UserRole } from '../../common/constants/user-role';
import { ShopStatus } from '../../common/constants/shop-status';
import {
  ForbiddenActionException,
  ShopAlreadyExistsException,
  ShopNameTakenException,
  ShopNotFoundException,
  TaxIdTakenException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { Shop } from './entities/shop.entity';
import { ShopDocumentService } from './shop-document.service';
import { ShopsRepository } from './shops.repository';

export interface ShopApplyInput {
  name: string;
  taxId: string;
  countryCode: string;
}

@Injectable()
export class ShopsService {
  constructor(
    private readonly shopsRepository: ShopsRepository,
    private readonly shopDocumentService: ShopDocumentService,
    private readonly usersService: UsersService,
    private readonly notificationsService: NotificationsService,
    private readonly audit: AuditLogger,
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

    const shop = existing
      ? await this.resubmit(existing, input, documentUrl)
      : await this.shopsRepository.insert({
          ownerId,
          name: input.name,
          taxId: input.taxId,
          countryCode: input.countryCode,
          documentUrl,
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

    return {
      message: 'Shop application submitted successfully',
      data: this.toShopView(shop),
    };
  }

  async getMyShop(ownerId: string) {
    const shop = await this.shopsRepository.findByOwnerId(ownerId);
    if (!shop) {
      throw new ShopNotFoundException();
    }
    return {
      message: 'Shop retrieved successfully',
      data: this.toShopView(shop),
    };
  }

  toShopView(shop: Shop) {
    return {
      id: shop.id,
      ownerId: shop.ownerId,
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
      createdAt: shop.createdAt,
      updatedAt: shop.updatedAt,
    };
  }

  private async resubmit(
    shop: Shop,
    input: ShopApplyInput,
    documentUrl: string,
  ): Promise<Shop> {
    const previousDocumentUrl = shop.documentUrl;

    shop.name = input.name;
    shop.taxId = input.taxId;
    shop.countryCode = input.countryCode.toUpperCase();
    shop.documentUrl = documentUrl;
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
    const admins = await this.usersService.findActiveByRole(UserRole.ADMIN);
    await Promise.all(
      admins.map((admin) =>
        this.notificationsService.create({
          userId: admin.id,
          title: 'New shop application',
          body: `Shop "${shop.name}" is pending review`,
        }),
      ),
    );
  }
}
