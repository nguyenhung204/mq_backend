import { DataSource } from 'typeorm';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  ForbiddenActionException,
  ShopNotApprovedException,
  ShopNotPendingException,
  ShopNotSuspendedException,
} from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { NotificationCenter } from '../notifications/notification-center.service';
import { UsersService } from '../users/users.service';
import { AdminShopsService } from './admin-shops.service';
import { Shop } from './entities/shop.entity';
import { ShopsRepository } from './shops.repository';
import { ShopsService } from './shops.service';

describe('AdminShopsService', () => {
  const shopsRepository = {
    findById: jest.fn(),
    save: jest.fn(),
    list: jest.fn(),
  };
  const shopsService = {
    toShopView: jest.fn((shop: Shop) => ({
      ...shop,
      taxId: (shop as { taxId?: string }).taxId ?? null,
      documentUrl: (shop as { documentUrl?: string }).documentUrl ?? null,
      bankInfo: (shop as { bankInfo?: unknown }).bankInfo ?? null,
    })),
  };
  const usersService = {
    findByIdOrFail: jest.fn(),
    findById: jest.fn(),
    resolveStaffBoundShopId: jest.fn().mockResolvedValue(null),
  };
  const notificationCenter = { dispatch: jest.fn() };
  const mailService = { send: jest.fn() };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const manager = {
    findOne: jest.fn(),
    save: jest.fn(),
  };
  const dataSource = {
    transaction: jest.fn((fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };

  const service = new AdminShopsService(
    shopsRepository as unknown as ShopsRepository,
    shopsService as unknown as ShopsService,
    usersService as unknown as UsersService,
    notificationCenter as unknown as NotificationCenter,
    mailService as unknown as MailService,
    audit as unknown as AuditLogger,
    { emit: jest.fn() } as any,
    dataSource as unknown as DataSource,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    usersService.findByIdOrFail.mockResolvedValue({
      id: 'u1',
      email: 'owner@example.com',
    });
  });

  describe('assertCanReadAdminShops', () => {
    it('allows Accountant (PAYOUT_SELLER ALL) for payout shop picker', () => {
      expect(() =>
        service.assertCanReadAdminShops({
          id: 'acc',
          roles: [UserRole.ACCOUNTANT],
        } as never),
      ).not.toThrow();
    });

    it('allows Admin (APPROVE_SELLER)', () => {
      expect(() =>
        service.assertCanReadAdminShops({
          id: 'admin',
          roles: [UserRole.ADMIN],
        } as never),
      ).not.toThrow();
    });

    it('rejects Seller (PAYOUT_SELLER is SHOP-scoped only)', () => {
      expect(() =>
        service.assertCanReadAdminShops({
          id: 'seller',
          roles: [UserRole.SELLER],
        } as never),
      ).toThrow(ForbiddenActionException);
    });
  });

  describe('sensitive shop data masking', () => {
    const shop = {
      id: 's1',
      ownerId: 'u1',
      taxId: '1234567890',
      documentUrl: 'https://cdn/shop-documents/u1/x.pdf',
      bankInfo: {
        bankName: 'VCB',
        accountNumber: '9704123412341234',
        accountName: 'Nguyen Van A',
        qrUrl: 'https://cdn/qr.webp',
      },
    };
    const warehouse = { id: 'w', roles: [UserRole.WAREHOUSE] } as never;
    const accountant = { id: 'a', roles: [UserRole.ACCOUNTANT] } as never;
    const admin = { id: 'ad', roles: [UserRole.ADMIN] } as never;

    beforeEach(() => {
      shopsRepository.list.mockResolvedValue({ items: [shop], total: 1, page: 1, pageSize: 20 });
      shopsRepository.findById.mockResolvedValue(shop);
      usersService.findById.mockResolvedValue({ id: 'u1', fullName: 'O', email: 'o@x.com' });
    });

    it('WAREHOUSE gets masked taxId, bank info and no KYC document (list)', async () => {
      const res = await service.list(warehouse, { page: 1, pageSize: 20 } as never);
      const json = JSON.stringify(res);
      expect(json).not.toContain('1234567890');
      expect(json).not.toContain('9704123412341234');
      expect(json).not.toContain('Nguyen');
      expect(json).not.toContain('shop-documents');
      expect(json).not.toContain('qr.webp');
      expect(json).toContain('***890');
      expect(json).toContain('****1234');
    });

    it('WAREHOUSE gets the masked view on detail too', async () => {
      const res = await service.getById(warehouse, 's1');
      expect(JSON.stringify(res)).not.toContain('9704123412341234');
      expect(res.data.taxId).toBe('***890');
    });

    it.each([
      ['ACCOUNTANT', accountant],
      ['ADMIN', admin],
    ])('%s still gets the full view', async (_n, actor) => {
      const res = await service.getById(actor, 's1');
      expect(res.data.taxId).toBe('1234567890');
      expect(res.data.bankInfo?.accountNumber).toBe('9704123412341234');
      expect(res.data.documentUrl).toContain('shop-documents');
    });
  });

  describe('list', () => {
    it('returns shops when actor can read', async () => {
      shopsRepository.list.mockResolvedValue({
        items: [{ id: 's1', name: 'Seed Shop', ownerId: 'u1' }],
        total: 1,
        page: 1,
        pageSize: 20,
      });
      usersService.findById.mockResolvedValue({
        id: 'u1',
        email: 'owner@example.com',
        fullName: 'Owner',
      });
      const result = await service.list(
        { id: 'acc', roles: [UserRole.ACCOUNTANT] } as never,
        { page: 1, pageSize: 20 },
      );
      expect(result.data.items).toHaveLength(1);
    });
  });

  describe('approve', () => {
    it('rejects when shop is not PENDING', async () => {
      shopsRepository.findById.mockResolvedValue({
        id: 's1',
        status: ShopStatus.APPROVED,
      });
      await expect(service.approve('admin', 's1')).rejects.toBeInstanceOf(
        ShopNotPendingException,
      );
    });

    it('approves in a transaction, grants SELLER, and emails owner', async () => {
      const shop = {
        id: 's1',
        ownerId: 'u1',
        name: 'My Shop',
        status: ShopStatus.PENDING,
      };
      shopsRepository.findById.mockResolvedValue(shop);
      manager.findOne.mockResolvedValue({
        id: 'u1',
        roles: [UserRole.BUYER],
      });
      manager.save.mockImplementation((_entity: unknown, value: unknown) =>
        Promise.resolve(value),
      );

      const result = await service.approve('admin', 's1');

      expect(dataSource.transaction).toHaveBeenCalled();
      expect(manager.save).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ roles: [UserRole.BUYER, UserRole.SELLER] }),
      );
      expect(notificationCenter.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'SHOP_APPROVED',
          meta: { shopId: 's1' },
        }),
      );
      expect(mailService.send).toHaveBeenCalledWith({
        template: 'SHOP_APPROVED',
        to: 'owner@example.com',
        variables: expect.objectContaining({ shopName: 'My Shop' }),
      });
      expect(result.data.status).toBe(ShopStatus.APPROVED);
    });
  });

  describe('reject', () => {
    it('rejects PENDING shop with reason and emails owner', async () => {
      const shop = {
        id: 's1',
        ownerId: 'u1',
        name: 'My Shop',
        status: ShopStatus.PENDING,
      } as Shop;
      shopsRepository.findById.mockResolvedValue(shop);
      shopsRepository.save.mockImplementation((s: Shop) => Promise.resolve(s));

      const result = await service.reject('admin', 's1', 'Invalid documents');

      expect(result.data.status).toBe(ShopStatus.REJECTED);
      expect(result.data.rejectionReason).toBe('Invalid documents');
      expect(mailService.send).toHaveBeenCalledWith({
        template: 'SHOP_REJECTED',
        to: 'owner@example.com',
        variables: {
          shopName: 'My Shop',
          message: 'Invalid documents',
        },
      });
    });
  });

  describe('violationLock', () => {
    it('rejects when shop is not APPROVED', async () => {
      shopsRepository.findById.mockResolvedValue({
        id: 's1',
        status: ShopStatus.PENDING,
      });
      await expect(service.violationLock('admin', 's1')).rejects.toBeInstanceOf(
        ShopNotApprovedException,
      );
    });

    it('locks APPROVED shop and emails owner', async () => {
      const shop = {
        id: 's1',
        ownerId: 'u1',
        name: 'My Shop',
        status: ShopStatus.APPROVED,
      } as Shop;
      shopsRepository.findById.mockResolvedValue(shop);
      shopsRepository.save.mockImplementation((s: Shop) => Promise.resolve(s));

      const result = await service.violationLock('admin', 's1', 'Fake goods');

      expect(result.data.status).toBe(ShopStatus.REJECTED);
      expect(result.data.violationFlag).toBe(true);
      expect(result.data.isSuspended).toBe(true);
      expect(mailService.send).toHaveBeenCalledWith({
        template: 'SHOP_SUSPENDED',
        to: 'owner@example.com',
        variables: {
          shopName: 'My Shop',
          message: 'Fake goods',
        },
      });
    });

    it('keeps in-app notify when mail fails and logs audit error', async () => {
      const shop = {
        id: 's1',
        ownerId: 'u1',
        name: 'My Shop',
        status: ShopStatus.APPROVED,
      } as Shop;
      shopsRepository.findById.mockResolvedValue(shop);
      shopsRepository.save.mockImplementation((s: Shop) => Promise.resolve(s));
      mailService.send.mockRejectedValue(new Error('smtp down'));

      const result = await service.violationLock('admin', 's1', 'Fake goods');

      expect(result.data.status).toBe(ShopStatus.REJECTED);
      expect(notificationCenter.dispatch).toHaveBeenCalled();
      expect(audit.error).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.shop.notify_mail',
          outcome: 'failure',
        }),
      );
    });
  });

  describe('violationUnlock', () => {
    it('rejects when shop is not suspended', async () => {
      shopsRepository.findById.mockResolvedValue({
        id: 's1',
        status: ShopStatus.APPROVED,
        isSuspended: false,
        violationFlag: false,
      });
      await expect(
        service.violationUnlock('admin', 's1'),
      ).rejects.toBeInstanceOf(ShopNotSuspendedException);
    });

    it('restores APPROVED and clears violation flags', async () => {
      const shop = {
        id: 's1',
        ownerId: 'u1',
        name: 'My Shop',
        status: ShopStatus.REJECTED,
        isSuspended: true,
        violationFlag: true,
        rejectionReason: 'Fake goods',
      } as Shop;
      shopsRepository.findById.mockResolvedValue(shop);
      shopsRepository.save.mockImplementation((s: Shop) => Promise.resolve(s));

      const result = await service.violationUnlock('admin', 's1');

      expect(result.data.status).toBe(ShopStatus.APPROVED);
      expect(result.data.violationFlag).toBe(false);
      expect(result.data.isSuspended).toBe(false);
      expect(result.data.rejectionReason).toBeNull();
      expect(mailService.send).toHaveBeenCalledWith({
        template: 'SHOP_APPROVED',
        to: 'owner@example.com',
        variables: expect.objectContaining({
          shopName: 'My Shop',
        }),
      });
      expect(notificationCenter.dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'SHOP_REINSTATED',
        }),
      );
    });
  });
});
