import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import {
  FinanceConfigNotPendingException,
  ForbiddenActionException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { FinanceCryptoService } from '../shared/finance-crypto.service';
import { FinanceConfigRepository } from './finance-config.repository';
import { FinanceConfigService } from './finance-config.service';

describe('FinanceConfigService', () => {
  const repo = {
    insert: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    findActive: jest.fn(),
    save: jest.fn(),
    deactivateAllActive: jest.fn(),
  };
  const crypto = {
    encrypt: jest.fn((v: string) => `enc:${v}`),
    decrypt: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new FinanceConfigService(
    repo as unknown as FinanceConfigRepository,
    crypto as unknown as FinanceCryptoService,
    audit as unknown as AuditLogger,
  );

  describe('getGlobalFundPercent', () => {
    it.each([
      ['2.0000', 0.02],
      ['0.0000', 0], // an admin who saved 0% gets no fund, not the 2% fallback
      ['0', 0],
      ['5.5000', 0.055],
      ['100.0000', 1],
    ])('active commissionPercent %s -> %s', async (stored, expected) => {
      repo.findActive.mockResolvedValueOnce({ commissionPercent: stored });
      expect(await service.getGlobalFundPercent()).toBe(expected);
    });

    it('no active config, or an unreadable / negative value -> the 2% fallback', async () => {
      repo.findActive.mockResolvedValueOnce(null);
      expect(await service.getGlobalFundPercent()).toBe(0.02);
      for (const bad of ['abc', '-1', 'NaN']) {
        repo.findActive.mockResolvedValueOnce({ commissionPercent: bad });
        expect(await service.getGlobalFundPercent()).toBe(0.02);
      }
    });
  });

  const superAdmin: AuthUser = {
    id: 'sa-1',
    email: 'sa@example.com',
    roles: [UserRole.SUPER_ADMIN],
    status: UserStatus.ACTIVE,
  };

  const accountant: AuthUser = {
    id: 'acc-1',
    email: 'acc@example.com',
    roles: [UserRole.ACCOUNTANT],
    status: UserStatus.ACTIVE,
  };

  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['platformFeePercent', { platformFeePercent: '100.01', commissionPercent: '10' }],
    ['platformFeePercent', { platformFeePercent: '-1', commissionPercent: '10' }],
    ['platformFeePercent', { platformFeePercent: '1e3', commissionPercent: '10' }],
    ['commissionPercent', { platformFeePercent: '5', commissionPercent: '250' }],
    ['commissionPercent', { platformFeePercent: '5', commissionPercent: 'abc' }],
  ])('M13: rejects out-of-range %s without inserting', async (field, dto) => {
    await expect(service.create(superAdmin, dto)).rejects.toThrow(
      new RegExp(`${field} must be a number between 0 and 100`),
    );
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('M13: accepts the 0 and 100 boundaries', async () => {
    repo.findActive.mockResolvedValue(null);
    repo.insert.mockImplementation(async (d) => ({
      id: 'c', ...d, createdAt: new Date(), updatedAt: new Date(),
    }));
    await expect(
      service.create(superAdmin, { platformFeePercent: '0', commissionPercent: '100' }),
    ).resolves.toBeDefined();
  });

  it('creates PENDING_APPROVAL config with encrypted keys', async () => {
    repo.findActive.mockResolvedValue(null);
    repo.insert.mockImplementation(async (data) => ({
      id: 'cfg-1',
      ...data,
      status: FinanceConfigStatus.PENDING_APPROVAL,
      rejectionReason: null,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    const result = await service.create(superAdmin, {
      platformFeePercent: '5.00',
      commissionPercent: '10.00',
      gatewayName: 'StubPay',
      apiKey: 'key',
      secretKey: 'secret',
    });

    expect(crypto.encrypt).toHaveBeenCalledWith('key');
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ pointUsdValue: '0.99999' }),
    );
    expect(result.data.status).toBe(FinanceConfigStatus.PENDING_APPROVAL);
    expect(result.data.hasApiKey).toBe(true);
    expect(result.data.pointUsdValue).toBe('0.99999');
  });

  it('stores Super Admin pointUsdValue on create', async () => {
    repo.insert.mockImplementation(async (data) => ({
      id: 'cfg-2',
      ...data,
      status: FinanceConfigStatus.PENDING_APPROVAL,
      rejectionReason: null,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    const result = await service.create(superAdmin, {
      platformFeePercent: '5.00',
      commissionPercent: '10.00',
      pointUsdValue: '1',
    });

    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ pointUsdValue: '1' }),
    );
    expect(result.data.pointUsdValue).toBe('1');
  });

  it('rejects invalid pointUsdValue', async () => {
    await expect(
      service.create(superAdmin, {
        platformFeePercent: '5.00',
        commissionPercent: '10.00',
        pointUsdValue: '0',
      }),
    ).rejects.toThrow(/pointUsdValue/);
  });

  it('inherits active pointUsdValue when omitted', async () => {
    repo.findActive.mockResolvedValue({ pointUsdValue: '1.25000000' });
    repo.insert.mockImplementation(async (data) => ({
      id: 'cfg-3',
      ...data,
      status: FinanceConfigStatus.PENDING_APPROVAL,
      rejectionReason: null,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));

    const result = await service.create(superAdmin, {
      platformFeePercent: '5.00',
      commissionPercent: '10.00',
    });

    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ pointUsdValue: '1.25' }),
    );
    expect(result.data.pointUsdValue).toBe('1.25');
  });

  it('forbids Accountant from submitting a new config', async () => {
    await expect(
      service.create(accountant, {
        platformFeePercent: '5.00',
        commissionPercent: '10.00',
        pointUsdValue: '1',
      }),
    ).rejects.toBeInstanceOf(ForbiddenActionException);
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('approves pending → ACTIVE and deactivates previous', async () => {
    repo.findById.mockResolvedValue({
      id: 'cfg-1',
      status: FinanceConfigStatus.PENDING_APPROVAL,
      platformFeePercent: '5',
      commissionPercent: '10',
      gatewayName: null,
      apiKeyEnc: null,
      secretKeyEnc: null,
      rejectionReason: null,
      createdByUserId: superAdmin.id,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    repo.save.mockImplementation(async (c) => c);

    const result = await service.approve(accountant, 'cfg-1');

    expect(repo.deactivateAllActive).toHaveBeenCalled();
    expect(result.data.status).toBe(FinanceConfigStatus.ACTIVE);
  });

  it('rejects approve when not pending', async () => {
    repo.findById.mockResolvedValue({
      id: 'cfg-1',
      status: FinanceConfigStatus.ACTIVE,
    });
    await expect(service.approve(accountant, 'cfg-1')).rejects.toBeInstanceOf(
      FinanceConfigNotPendingException,
    );
  });

  describe('maker-checker (A6)', () => {
    const pendingBy = (creatorId: string) => ({
      id: 'cfg-1',
      status: FinanceConfigStatus.PENDING_APPROVAL,
      platformFeePercent: '5',
      commissionPercent: '10',
      createdByUserId: creatorId,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const adminUser: AuthUser = {
      id: 'adm-1',
      email: 'adm@example.com',
      roles: [UserRole.ACCOUNTANT],
      status: UserStatus.ACTIVE,
    };

    beforeEach(() => repo.save.mockImplementation(async (c) => c));

    it('rejects approve and reject of own config for a non-SUPER_ADMIN approver', async () => {
      repo.findById.mockResolvedValue(pendingBy(adminUser.id));
      await expect(service.approve(adminUser, 'cfg-1')).rejects.toBeInstanceOf(
        ForbiddenActionException,
      );
      await expect(
        service.reject(adminUser, 'cfg-1', 'no'),
      ).rejects.toBeInstanceOf(ForbiddenActionException);
      expect(repo.deactivateAllActive).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
    });

    it('allows a different approver and audits selfApproved=false', async () => {
      repo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      await service.approve(accountant, 'cfg-1');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.finance.config.approve',
          meta: { selfApproved: false },
        }),
      );
    });

    it('allows SUPER_ADMIN to approve its own config and audits selfApproved=true', async () => {
      repo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      const result = await service.approve(superAdmin, 'cfg-1');
      expect(result.data.status).toBe(FinanceConfigStatus.ACTIVE);
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.finance.config.approve',
          actorId: superAdmin.id,
          meta: { selfApproved: true },
        }),
      );
    });

    it('allows SUPER_ADMIN to reject its own config and audits selfApproved=true', async () => {
      repo.findById.mockResolvedValue(pendingBy(superAdmin.id));
      await service.reject(superAdmin, 'cfg-1', 'typo');
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'admin.finance.config.reject',
          meta: { selfApproved: true },
        }),
      );
    });
  });
});
