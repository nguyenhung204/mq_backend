import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';
import { UserRole } from '../../../common/constants/user-role';
import { UserStatus } from '../../../common/constants/user-status';
import { FinanceConfigNotPendingException } from '../../../common/errors/domain.exceptions';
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

  it('creates PENDING_APPROVAL config with encrypted keys', async () => {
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
    expect(result.data.status).toBe(FinanceConfigStatus.PENDING_APPROVAL);
    expect(result.data.hasApiKey).toBe(true);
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
});
