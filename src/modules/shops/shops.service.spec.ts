import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  ShopAlreadyExistsException,
  ShopNameTakenException,
  ShopNotEligibleException,
  ShopNotFoundException,
  TaxIdTakenException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from '../users/users.service';
import { Shop } from './entities/shop.entity';
import { ShopBrandingImageService } from './shop-branding-image.service';
import { ShopDocumentService } from './shop-document.service';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

describe('ShopsService', () => {
  const shopsRepository = {
    findById: jest.fn(),
    findByOwnerId: jest.fn(),
    findByName: jest.fn(),
    findByTaxIdAndCountry: jest.fn(),
    insert: jest.fn(),
    save: jest.fn(),
  };
  const shopDocumentService = {
    upload: jest.fn(),
    deleteByUrl: jest.fn(),
  };
  const shopBrandingImageService = {
    upload: jest.fn(),
    deleteByUrl: jest.fn(),
  };
  const usersService = {
    findActiveByRole: jest.fn(),
    findById: jest.fn().mockResolvedValue({
      id: 'user-1',
      email: 'seller@example.com',
      fullName: 'Seller',
    }),
  };
  const notificationsService = {
    create: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new ShopsService(
    shopsRepository as unknown as ShopsRepository,
    shopDocumentService as unknown as ShopDocumentService,
    shopBrandingImageService as unknown as ShopBrandingImageService,
    usersService as unknown as UsersService,
    notificationsService as unknown as NotificationsService,
    audit as unknown as AuditLogger,
  );

  const applyInput = {
    name: 'My Shop',
    taxId: '123456789',
    countryCode: 'VN',
    bankName: 'Vietcombank',
    accountNumber: '0011004012345',
    accountName: 'NGUYEN VAN A',
  };
  const documentFile = {
    buffer: Buffer.from('img'),
    size: 100,
    mimetype: 'image/png',
  } as Express.Multer.File;

  const eligibleShop = {
    id: 's1',
    ownerId: 'u1',
    name: 'My Shop',
    taxId: '123',
    countryCode: 'VN',
    documentUrl: 'http://minio/doc.webp',
    logoUrl: null,
    bannerUrl: null,
    status: ShopStatus.APPROVED,
    rejectionReason: null,
    violationFlag: false,
    isSuspended: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  } as Shop;

  beforeEach(() => {
    jest.clearAllMocks();
    usersService.findActiveByRole.mockResolvedValue([]);
    shopDocumentService.upload.mockResolvedValue('http://minio/doc.webp');
  });

  it('rejects non-buyer applicants', async () => {
    await expect(
      service.apply('u1', [UserRole.SELLER], applyInput, documentFile),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('rejects when an active application already exists', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      id: 's1',
      status: ShopStatus.PENDING,
    });
    await expect(
      service.apply('u1', [UserRole.BUYER], applyInput, documentFile),
    ).rejects.toBeInstanceOf(ShopAlreadyExistsException);
  });

  it('rejects duplicate shop name', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    shopsRepository.findByName.mockResolvedValue({ id: 'other' });
    await expect(
      service.apply('u1', [UserRole.BUYER], applyInput, documentFile),
    ).rejects.toBeInstanceOf(ShopNameTakenException);
  });

  it('rejects duplicate tax id in same country', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    shopsRepository.findByName.mockResolvedValue(null);
    shopsRepository.findByTaxIdAndCountry.mockResolvedValue({ id: 'other' });
    await expect(
      service.apply('u1', [UserRole.BUYER], applyInput, documentFile),
    ).rejects.toBeInstanceOf(TaxIdTakenException);
  });

  it('creates pending shop and notifies admins', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    shopsRepository.findByName.mockResolvedValue(null);
    shopsRepository.findByTaxIdAndCountry.mockResolvedValue(null);
    shopsRepository.insert.mockResolvedValue({
      id: 's1',
      ownerId: 'u1',
      name: 'My Shop',
      status: ShopStatus.PENDING,
      violationFlag: false,
    } as Shop);
    usersService.findActiveByRole.mockResolvedValue([{ id: 'admin-1' }]);

    const result = await service.apply(
      'u1',
      [UserRole.BUYER],
      applyInput,
      documentFile,
    );

    expect(shopsRepository.insert).toHaveBeenCalled();
    expect(usersService.findActiveByRole).toHaveBeenCalledWith(UserRole.ADMIN);
    expect(usersService.findActiveByRole).toHaveBeenCalledWith(
      UserRole.SUPER_ADMIN,
    );
    expect(notificationsService.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-1',
        type: 'SHOP_APPLICATION_NEW',
        meta: expect.objectContaining({ shopId: expect.any(String) }),
      }),
    );
    expect(result.data.status).toBe(ShopStatus.PENDING);
  });

  it('allows resubmission after rejection and replaces document', async () => {
    const rejected = {
      id: 's1',
      ownerId: 'u1',
      name: 'Old Name',
      taxId: '111',
      countryCode: 'VN',
      documentUrl: 'http://minio/old.webp',
      status: ShopStatus.REJECTED,
      rejectionReason: 'bad docs',
      isSuspended: false,
      violationFlag: false,
    } as Shop;
    shopsRepository.findByOwnerId.mockResolvedValue(rejected);
    shopsRepository.findByName.mockResolvedValue(null);
    shopsRepository.findByTaxIdAndCountry.mockResolvedValue(null);
    shopsRepository.save.mockImplementation(async (shop) => shop);
    shopDocumentService.upload.mockResolvedValue('http://minio/new.webp');

    const result = await service.apply(
      'u1',
      [UserRole.BUYER],
      applyInput,
      documentFile,
    );

    expect(result.data.status).toBe(ShopStatus.PENDING);
    expect(shopDocumentService.deleteByUrl).toHaveBeenCalledWith(
      'http://minio/old.webp',
    );
  });

  it('getMyShop throws when missing', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    await expect(service.getMyShop('u1')).rejects.toBeInstanceOf(
      ShopNotFoundException,
    );
  });

  it('updates logo for eligible approved shop', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      ...eligibleShop,
      logoUrl: 'http://minio/old-logo.webp',
    });
    shopBrandingImageService.upload.mockResolvedValue(
      'http://minio/new-logo.webp',
    );
    shopsRepository.save.mockImplementation(async (shop) => shop);

    const result = await service.updateLogo('u1', [UserRole.SELLER], {
      buffer: Buffer.from('x'),
      size: 10,
      mimetype: 'image/png',
    } as Express.Multer.File);

    expect(result.data.logoUrl).toBe('http://minio/new-logo.webp');
    expect(shopBrandingImageService.deleteByUrl).toHaveBeenCalledWith(
      'http://minio/old-logo.webp',
    );
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.logo.update' }),
    );
  });

  it('updates payment QR for eligible approved shop', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      ...eligibleShop,
      bankInfo: {
        bankName: 'Vietcombank',
        accountNumber: '0011004012345',
        accountName: 'NGUYEN VAN A',
        qrUrl: 'http://minio/old-qr.webp',
      },
    });
    shopBrandingImageService.upload.mockResolvedValue(
      'http://minio/new-qr.webp',
    );
    shopsRepository.save.mockImplementation(async (shop) => shop);

    const result = await service.updatePaymentQr('u1', [UserRole.SELLER], {
      buffer: Buffer.from('x'),
      size: 10,
      mimetype: 'image/png',
    } as Express.Multer.File);

    expect(result.data.bankInfo?.qrUrl).toBe('http://minio/new-qr.webp');
    expect(shopBrandingImageService.upload).toHaveBeenCalledWith(
      's1',
      'qr',
      expect.any(Object),
    );
    expect(shopBrandingImageService.deleteByUrl).toHaveBeenCalledWith(
      'http://minio/old-qr.webp',
    );
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.payment_qr.update' }),
    );
  });

  it('preserves existing QR when bank info PATCH omits qrUrl', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      ...eligibleShop,
      bankInfo: {
        bankName: 'Vietcombank',
        accountNumber: '0011004012345',
        accountName: 'NGUYEN VAN A',
        qrUrl: 'http://minio/keep-qr.webp',
      },
    });
    shopsRepository.save.mockImplementation(async (shop) => shop);

    const result = await service.updateBankInfo('u1', [UserRole.SELLER], {
      bankName: 'ACB',
      accountNumber: '0011004012345',
      accountName: 'NGUYEN VAN A',
    });

    expect(result.data.bankInfo?.bankName).toBe('ACB');
    expect(result.data.bankInfo?.qrUrl).toBe('http://minio/keep-qr.webp');
  });

  it('rejects branding update when shop is not approved', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      ...eligibleShop,
      status: ShopStatus.PENDING,
    });

    await expect(
      service.updateBanner('u1', [UserRole.SELLER], documentFile),
    ).rejects.toBeInstanceOf(ShopNotEligibleException);
  });

  it('returns public storefront for APPROVED shop', async () => {
    shopsRepository.findById.mockResolvedValue(eligibleShop);

    const result = await service.getStorefront('s1');

    expect(result.message).toMatch(/retrieved/i);
    expect(result.data).toEqual({
      id: 's1',
      name: 'My Shop',
      logoUrl: null,
      bannerUrl: null,
      countryCode: 'VN',
      contactEmail: 'seller@example.com',
    });
    expect(result.data).not.toHaveProperty('taxId');
    expect(result.data).not.toHaveProperty('ownerId');
    expect(result.data).not.toHaveProperty('documentUrl');
    expect(result.data).not.toHaveProperty('ownerEmail');
  });

  it('404 storefront when shop is PENDING or suspended', async () => {
    shopsRepository.findById.mockResolvedValue({
      ...eligibleShop,
      status: ShopStatus.PENDING,
    });
    await expect(service.getStorefront('s1')).rejects.toBeInstanceOf(
      ShopNotFoundException,
    );

    shopsRepository.findById.mockResolvedValue({
      ...eligibleShop,
      isSuspended: true,
    });
    await expect(service.getStorefront('s1')).rejects.toBeInstanceOf(
      ShopNotFoundException,
    );
  });
});
