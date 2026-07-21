import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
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
import { ShopsService } from './shops.service';

describe('ShopsService', () => {
  const shopsRepository = {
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
  const usersService = {
    findActiveByRole: jest.fn(),
  };
  const notificationsService = {
    create: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new ShopsService(
    shopsRepository as unknown as ShopsRepository,
    shopDocumentService as unknown as ShopDocumentService,
    usersService as unknown as UsersService,
    notificationsService as unknown as NotificationsService,
    audit as unknown as AuditLogger,
  );

  const applyInput = { name: 'My Shop', taxId: '123456789', countryCode: 'VN' };
  const documentFile = {
    buffer: Buffer.from('img'),
    size: 100,
    mimetype: 'image/png',
  } as Express.Multer.File;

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

  it('enforces one-shop rule for PENDING/APPROVED shops', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      id: 's1',
      status: ShopStatus.PENDING,
      isSuspended: false,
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

  it('rejects duplicate taxId within same country', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    shopsRepository.findByName.mockResolvedValue(null);
    shopsRepository.findByTaxIdAndCountry.mockResolvedValue({ id: 'other' });
    await expect(
      service.apply('u1', [UserRole.BUYER], applyInput, documentFile),
    ).rejects.toBeInstanceOf(TaxIdTakenException);
  });

  it('creates PENDING shop and notifies admins', async () => {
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
    expect(notificationsService.create).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1' }),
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
    shopsRepository.save.mockImplementation((shop: Shop) =>
      Promise.resolve(shop),
    );

    const result = await service.apply(
      'u1',
      [UserRole.BUYER],
      applyInput,
      documentFile,
    );

    expect(result.data.status).toBe(ShopStatus.PENDING);
    expect(result.data.rejectionReason).toBeNull();
    expect(shopDocumentService.deleteByUrl).toHaveBeenCalledWith(
      'http://minio/old.webp',
    );
  });

  it('getMyShop throws when user has no shop', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(null);
    await expect(service.getMyShop('u1')).rejects.toBeInstanceOf(
      ShopNotFoundException,
    );
  });
});
