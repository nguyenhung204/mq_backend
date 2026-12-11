import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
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
import { NotificationCenter } from '../notifications/notification-center.service';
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
  const realBranding = new ShopBrandingImageService({
    extractKeyFromPublicUrl: (url: string) =>
      url.startsWith('http://minio/') ? url.slice('http://minio/'.length) : null,
  } as never);
  const shopBrandingImageService = {
    upload: jest.fn(),
    deleteByUrl: jest.fn(),
    // Real ownership logic over a fake storage host (not a stub that always agrees).
    isOwnedUrl: jest.fn((shopId: string, kind: 'logo' | 'banner' | 'qr', url: string) =>
      realBranding.isOwnedUrl(shopId, kind, url),
    ),
  };
  const usersService = {
    findByIdOrFail: jest.fn(),
    findActiveByRole: jest.fn(),
    findById: jest.fn().mockResolvedValue({
      id: 'user-1',
      email: 'seller@example.com',
      fullName: 'Seller',
    }),
  };
  const notificationCenter = {
    dispatch: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const password = { verify: jest.fn() };

  const service = new ShopsService(
    shopsRepository as unknown as ShopsRepository,
    shopDocumentService as unknown as ShopDocumentService,
    shopBrandingImageService as unknown as ShopBrandingImageService,
    usersService as unknown as UsersService,
    notificationCenter as unknown as NotificationCenter,
    audit as unknown as AuditLogger,
    password as never,
    { begin: jest.fn().mockResolvedValue(1), finish: jest.fn() } as never,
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
    usersService.findByIdOrFail.mockResolvedValue({ id: 'u1', walletPinHash: 'hash' });
    password.verify.mockResolvedValue(true);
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
    expect(notificationCenter.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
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
      's1',
      'logo',
    );
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'shop.logo.update' }),
    );
  });

  it('a suspension made while the logo uploads is not overwritten', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({ ...eligibleShop });
    shopBrandingImageService.upload.mockImplementation(async () => {
      // an admin suspends the shop while the file is still on its way
      shopsRepository.findByOwnerId.mockResolvedValue({ ...eligibleShop, isSuspended: true });
      return 'http://minio/new-logo.webp';
    });

    await expect(
      service.updateLogo('u1', [UserRole.SELLER], { buffer: Buffer.from('x'), size: 10, mimetype: 'image/png' } as Express.Multer.File),
    ).rejects.toBeInstanceOf(ShopNotEligibleException);
    expect(shopsRepository.save).not.toHaveBeenCalled();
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

    const result = await service.updatePaymentQr(
      'u1',
      [UserRole.SELLER],
      {
        buffer: Buffer.from('x'),
        size: 10,
        mimetype: 'image/png',
      } as Express.Multer.File,
      '123456',
    );

    expect(result.data.bankInfo?.qrUrl).toBe('http://minio/new-qr.webp');
    expect(shopBrandingImageService.upload).toHaveBeenCalledWith(
      's1',
      'qr',
      expect.any(Object),
    );
    expect(shopBrandingImageService.deleteByUrl).toHaveBeenCalledWith(
      'http://minio/old-qr.webp',
      's1',
      'qr',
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
      pin: '123456',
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

  // ── N6: payout-destination changes need the wallet PIN ───────────────
  describe('updateBankInfo re-auth (N6)', () => {
    const base = { bankName: 'ACB', accountNumber: '0011004012345', accountName: 'NGUYEN VAN A' };
    beforeEach(() => {
      shopsRepository.findByOwnerId.mockResolvedValue({
        ...eligibleShop,
        bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: null },
      });
      shopsRepository.save.mockImplementation(async (shop) => shop);
    });

    it('rejects a wrong PIN and does not save', async () => {
      password.verify.mockResolvedValue(false);
      await expect(
        service.updateBankInfo('u1', [UserRole.SELLER], { ...base, pin: '000000' }),
      ).rejects.toBeInstanceOf(WalletPinInvalidException);
      expect(shopsRepository.save).not.toHaveBeenCalled();
    });

    it('rejects when the seller has no wallet PIN yet', async () => {
      usersService.findByIdOrFail.mockResolvedValue({ id: 'u1', walletPinHash: null });
      await expect(
        service.updateBankInfo('u1', [UserRole.SELLER], { ...base, pin: '123456' }),
      ).rejects.toBeInstanceOf(WalletPinRequiredException);
      expect(shopsRepository.save).not.toHaveBeenCalled();
    });

    it('saves with a valid PIN and audits which fields changed (never the values)', async () => {
      await service.updateBankInfo('u1', [UserRole.SELLER], { ...base, pin: '123456' });
      expect(password.verify).toHaveBeenCalledWith('hash', '123456');
      const call = audit.info.mock.calls.find(
        ([e]) => e.action === 'shop.bank_info.update',
      )?.[0];
      expect(call.meta).toEqual({
        pinVerified: true,
        changed: ['bankName', 'accountNumber', 'accountName'],
      });
      expect(JSON.stringify(call)).not.toContain('0011004012345');
    });
  });

  // ── P4: QR url ownership ─────────────────────────────────────────────
  describe('qrUrl ownership (P4)', () => {
    const base = { bankName: 'ACB', accountNumber: '0011004012345', accountName: 'NGUYEN VAN A', pin: '123456' };
    beforeEach(() => {
      shopsRepository.findByOwnerId.mockResolvedValue({
        ...eligibleShop,
        bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: null },
      });
      shopsRepository.save.mockImplementation(async (shop) => shop);
    });

    it.each([
      'http://minio/orders/o1/payment-proof/x.webp',
      'http://minio/shops/other-shop/qr/x.webp',
      'http://minio/shops/s1/logo/x.webp',
      'http://minio/shops/s1/qr/../../orders/o1/x.webp',
    ])('rejects a foreign qrUrl %s', async (qrUrl) => {
      await expect(
        service.updateBankInfo('u1', [UserRole.SELLER], { ...base, qrUrl }),
      ).rejects.toBeInstanceOf(InvalidShopImageException);
      expect(shopsRepository.save).not.toHaveBeenCalled();
    });

    it('accepts the shop own QR url and null', async () => {
      const own = 'http://minio/shops/s1/qr/a.webp';
      const r = await service.updateBankInfo('u1', [UserRole.SELLER], { ...base, qrUrl: own });
      expect(r.data.bankInfo?.qrUrl).toBe(own);
      const r2 = await service.updateBankInfo('u1', [UserRole.SELLER], { ...base, qrUrl: null });
      expect(r2.data.bankInfo?.qrUrl).toBeNull();
    });

    it('an unchanged legacy qrUrl does not block unrelated edits', async () => {
      shopsRepository.findByOwnerId.mockResolvedValue({
        ...eligibleShop,
        bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: 'http://legacy/x.png' },
      });
      await expect(
        service.updateBankInfo('u1', [UserRole.SELLER], { ...base, qrUrl: 'http://legacy/x.png' }),
      ).resolves.toBeDefined();
    });

    it('apply rejects a qrUrl for a brand-new shop (nothing to own yet)', async () => {
      shopsRepository.findByOwnerId.mockResolvedValue(null);
      shopsRepository.findByName.mockResolvedValue(null);
      shopsRepository.findByTaxIdAndCountry.mockResolvedValue(null);
      await expect(
        service.apply(
          'u1',
          [UserRole.BUYER],
          { ...applyInput, qrUrl: 'http://minio/orders/o1/proof.webp' },
          documentFile,
        ),
      ).rejects.toBeInstanceOf(InvalidShopImageException);
      expect(shopsRepository.insert).not.toHaveBeenCalled();
    });
  });

  // ── N6 (round 2): QR replacement needs the wallet PIN ────────────────
  describe('updatePaymentQr PIN (M-1)', () => {
    const file = { buffer: Buffer.from('x'), size: 10, mimetype: 'image/png' } as Express.Multer.File;
    beforeEach(() => {
      shopsRepository.findByOwnerId.mockResolvedValue({
        ...eligibleShop,
        bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: null },
      });
      shopBrandingImageService.upload.mockResolvedValue('http://minio/shops/s1/qr/n.webp');
      shopsRepository.save.mockImplementation(async (shop) => shop);
    });

    it('wrong PIN: nothing is uploaded or saved', async () => {
      password.verify.mockResolvedValue(false);
      await expect(
        service.updatePaymentQr('u1', [UserRole.SELLER], file, '000000'),
      ).rejects.toBeInstanceOf(WalletPinInvalidException);
      expect(shopBrandingImageService.upload).not.toHaveBeenCalled();
      expect(shopsRepository.save).not.toHaveBeenCalled();
    });

    it('no wallet PIN set: WalletPinRequired, nothing uploaded', async () => {
      usersService.findByIdOrFail.mockResolvedValue({ id: 'u1', walletPinHash: null });
      await expect(
        service.updatePaymentQr('u1', [UserRole.SELLER], file, '123456'),
      ).rejects.toBeInstanceOf(WalletPinRequiredException);
      expect(shopBrandingImageService.upload).not.toHaveBeenCalled();
    });

    it('Q19: replacing the QR keeps the bank text fields and changes only qrUrl', async () => {
      shopsRepository.findByOwnerId.mockResolvedValue({
        ...eligibleShop,
        bankInfo: {
          bankName: 'VCB',
          accountNumber: '111222',
          accountName: 'HOLDER',
          qrUrl: 'http://minio/shops/s1/qr/old.webp',
        },
      });
      await service.updatePaymentQr('u1', [UserRole.SELLER], file, '123456');
      const saved = shopsRepository.save.mock.calls[0][0];
      expect(saved.bankInfo).toEqual({
        bankName: 'VCB',
        accountNumber: '111222',
        accountName: 'HOLDER',
        qrUrl: 'http://minio/shops/s1/qr/n.webp',
      });
    });

    it('valid PIN: audited with pinVerified and the field name', async () => {
      await service.updatePaymentQr('u1', [UserRole.SELLER], file, '123456');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'shop.payment_qr.update',
          meta: expect.objectContaining({ pinVerified: true, changed: ['qrUrl'] }),
        }),
      );
    });
  });

  // ── payment-profile (round 2: original behaviour restored) ───────────
  describe('getPaymentProfile', () => {
    const shop = {
      ...eligibleShop,
      name: 'Shop',
      bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: null },
    };

    it('returns the profile of an APPROVED shop to any caller (checkout shows it pre-order)', async () => {
      shopsRepository.findById.mockResolvedValue(shop);
      const r = await service.getPaymentProfile('s1');
      expect(r.data.accountNumber).toBe('111');
      expect(r.data).not.toHaveProperty('taxId');
    });

    it('PP7/PP8: exact response keys, qrUrl present, no owner/tax data', async () => {
      shopsRepository.findById.mockResolvedValue({
        ...shop,
        ownerId: 'owner-9',
        taxId: 'TAX',
        bankInfo: { ...shop.bankInfo, qrUrl: 'http://minio/shops/s1/qr/a.webp' },
      });
      const r = await service.getPaymentProfile('s1');
      expect(Object.keys(r.data).sort()).toEqual([
        'accountName',
        'accountNumber',
        'bankName',
        'qrUrl',
        'shopId',
        'shopName',
      ]);
      expect(r.data.qrUrl).toBe('http://minio/shops/s1/qr/a.webp');
      expect(JSON.stringify(r)).not.toMatch(/owner-9|TAX/);
    });

    it.each([
      ['pending', { ...shop, status: ShopStatus.PENDING }],
      ['suspended', { ...shop, isSuspended: true }],
      ['unknown', null],
    ])('404 for a %s shop', async (_n, found) => {
      shopsRepository.findById.mockResolvedValue(found);
      await expect(service.getPaymentProfile('s1')).rejects.toBeInstanceOf(
        ShopNotFoundException,
      );
    });
  });
  // N-4: violation-lock writes status REJECTED + violationFlag + isSuspended,
  // so storefront and payment-profile (both gate on APPROVED && !isSuspended)
  // must treat a violation-locked shop as unavailable.
  describe('N-4: violation-locked shop is unavailable', () => {
    const locked = {
      ...eligibleShop,
      name: 'Shop',
      status: ShopStatus.REJECTED,
      violationFlag: true,
      isSuspended: true,
      bankInfo: { bankName: 'VCB', accountNumber: '111', accountName: 'X', qrUrl: null },
    };
    it('payment-profile and storefront return 404', async () => {
      shopsRepository.findById.mockResolvedValue(locked);
      await expect(service.getPaymentProfile('s1')).rejects.toBeInstanceOf(
        ShopNotFoundException,
      );
      await expect(service.getStorefront('s1')).rejects.toBeInstanceOf(
        ShopNotFoundException,
      );
    });
    it('even a flag-only lock (isSuspended false, still APPROVED) is not served', async () => {
      shopsRepository.findById.mockResolvedValue({
        ...locked,
        status: ShopStatus.APPROVED,
        isSuspended: false,
      });
      await expect(service.getPaymentProfile('s1')).rejects.toBeInstanceOf(
        ShopNotFoundException,
      );
      // SS02a: the storefront gate checks the flag too
      await expect(service.getStorefront('s1')).rejects.toBeInstanceOf(
        ShopNotFoundException,
      );
    });
  });
});
