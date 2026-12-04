import { DataSource, Repository } from 'typeorm';
import { Permission, PermissionScope } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  RbacMatrixInvalidException,
  RbacMatrixLockoutException,
} from '../../common/errors/domain.exceptions';
import {
  clearRuntimePermissionOverrides,
  getRolePermissionScope,
} from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { RbacPermissionOverride } from './entities/rbac-permission-override.entity';
import { RbacMatrixService } from './rbac-matrix.service';

describe('RbacMatrixService', () => {
  const stored: RbacPermissionOverride[] = [];

  const overridesRepo = {
    find: jest.fn(async () => [...stored]),
    count: jest.fn(async () => stored.length),
    clear: jest.fn(async () => {
      stored.length = 0;
    }),
  };

  const deleteExecute = jest.fn(async () => {
    // no-op for mock; service tests focus on lockout + memory sync path
  });
  const upsertExecute = jest.fn(async () => undefined);

  const manager = {
    createQueryBuilder: jest.fn(() => {
      const qb: Record<string, jest.Mock> = {};
      qb.delete = jest.fn(() => qb);
      qb.from = jest.fn(() => qb);
      qb.where = jest.fn(() => qb);
      qb.insert = jest.fn(() => qb);
      qb.into = jest.fn(() => qb);
      qb.values = jest.fn(() => qb);
      qb.orUpdate = jest.fn(() => qb);
      qb.execute = jest.fn(async () => {
        // Prefer upsert execute when chain has orUpdate
        if ((qb.orUpdate as jest.Mock).mock.calls.length > 0) {
          return upsertExecute();
        }
        return deleteExecute();
      });
      return qb;
    }),
  };

  const dataSource = {
    transaction: jest.fn(async (fn: (m: typeof manager) => Promise<unknown>) =>
      fn(manager),
    ),
  };

  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  let service: RbacMatrixService;

  beforeEach(() => {
    jest.clearAllMocks();
    stored.length = 0;
    clearRuntimePermissionOverrides();
    service = new RbacMatrixService(
      overridesRepo as unknown as Repository<RbacPermissionOverride>,
      dataSource as unknown as DataSource,
      audit as unknown as AuditLogger,
    );
    service.disablePeriodicSync();
  });

  afterEach(() => {
    clearRuntimePermissionOverrides();
  });

  it('syncOverridesToMemory loads DB rows into runtime map', async () => {
    stored.push({
      id: '1',
      role: UserRole.BUYER,
      permission: Permission.CREATE_PRODUCT,
      scope: PermissionScope.SELF,
      updatedByUserId: 'actor',
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await service.syncOverridesToMemory();

    expect(
      getRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.SELF);
  });

  it('rejects upsert without scope when clear is false', async () => {
    await expect(
      service.upsertOverrides('actor-1', {
        cells: [
          {
            role: UserRole.BUYER,
            permission: Permission.VIEW_PROFILE,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(RbacMatrixInvalidException);
  });

  it('rejects SUPER_ADMIN lockout on CONFIG_SYS NONE', async () => {
    await expect(
      service.upsertOverrides('actor-1', {
        cells: [
          {
            role: UserRole.SUPER_ADMIN,
            permission: Permission.CONFIG_SYS,
            scope: PermissionScope.NONE,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(RbacMatrixLockoutException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('upserts cells in a transaction then syncs memory', async () => {
    upsertExecute.mockImplementation(async () => {
      stored.push({
        id: '1',
        role: UserRole.ADMIN,
        permission: Permission.CONFIG_SECURE,
        scope: PermissionScope.APPROVE,
        updatedByUserId: 'actor-1',
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });

    const result = await service.upsertOverrides('actor-1', {
      cells: [
        {
          role: UserRole.ADMIN,
          permission: Permission.CONFIG_SECURE,
          scope: PermissionScope.APPROVE,
        },
      ],
    });

    expect(dataSource.transaction).toHaveBeenCalled();
    expect(result.data.upserted).toBe(1);
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.rbac.matrix.update',
        meta: expect.objectContaining({
          cells: [{ role: UserRole.ADMIN, permission: Permission.CONFIG_SECURE, scope: PermissionScope.APPROVE }],
        }),
      }),
    );
    expect(
      getRolePermissionScope(UserRole.ADMIN, Permission.CONFIG_SECURE),
    ).toBe(PermissionScope.APPROVE);
  });

  it('resetAll clears DB and runtime map', async () => {
    stored.push({
      id: '1',
      role: UserRole.BUYER,
      permission: Permission.CREATE_PRODUCT,
      scope: PermissionScope.SELF,
      updatedByUserId: 'actor',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await service.syncOverridesToMemory();

    const result = await service.resetAll('actor-1');

    expect(overridesRepo.clear).toHaveBeenCalled();
    expect(result.data.overrideCount).toBe(0);
    expect(
      getRolePermissionScope(UserRole.BUYER, Permission.CREATE_PRODUCT),
    ).toBe(PermissionScope.NONE);
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin.rbac.matrix.reset' }),
    );
  });

  it('periodicSync is a no-op when disabled', async () => {
    const spy = jest.spyOn(service, 'syncOverridesToMemory');
    await service.periodicSync();
    expect(spy).not.toHaveBeenCalled();
  });
});
