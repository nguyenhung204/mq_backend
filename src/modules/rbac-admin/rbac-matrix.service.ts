import { Injectable, OnModuleInit } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import {
  Permission,
  PermissionScope,
  PERMISSION_DESCRIPTIONS,
} from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import {
  RbacMatrixInvalidException,
  RbacMatrixLockoutException,
} from '../../common/errors/domain.exceptions';
import {
  clearRuntimePermissionOverrides,
  getDefaultRolePermissionScope,
  getRolePermissionScope,
  permissionOverrideKey,
  setRuntimePermissionOverrides,
} from '../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../infra/logging/audit-logger';
import {
  RbacMatrixCellDto,
  UpsertRbacMatrixOverridesDto,
} from './dto/rbac-matrix.dto';
import { RbacPermissionOverride } from './entities/rbac-permission-override.entity';

/** Permissions Super Admin must retain (not NONE) to avoid self-lockout. */
const SUPER_ADMIN_PROTECTED: Permission[] = [
  Permission.CONFIG_SYS,
  Permission.ASSIGN_ROLES,
  Permission.MANAGE_STAFF,
  Permission.VIEW_USERS,
];

const ALL_ROLES = Object.values(UserRole);
const ALL_PERMISSIONS = Object.values(Permission);

export type RbacMatrixCellView = {
  role: UserRole;
  permission: Permission;
  scope: PermissionScope;
  defaultScope: PermissionScope;
  overridden: boolean;
  description: string;
};

@Injectable()
export class RbacMatrixService implements OnModuleInit {
  /** When false, @Interval is a no-op (unit tests). */
  private syncEnabled = true;

  constructor(
    @InjectRepository(RbacPermissionOverride)
    private readonly overrides: Repository<RbacPermissionOverride>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly audit: AuditLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.syncOverridesToMemory();
  }

  /** Disable periodic DB sync (call from unit tests). */
  disablePeriodicSync(): void {
    this.syncEnabled = false;
  }

  @Interval(30_000)
  async periodicSync(): Promise<void> {
    if (!this.syncEnabled) {
      return;
    }
    await this.syncOverridesToMemory();
  }

  async getMatrix() {
    const rows = await this.overrides.find();
    const overrideKeys = new Set(
      rows.map((r) => permissionOverrideKey(r.role, r.permission)),
    );

    const cells: RbacMatrixCellView[] = [];
    for (const permission of ALL_PERMISSIONS) {
      for (const role of ALL_ROLES) {
        const defaultScope = getDefaultRolePermissionScope(role, permission);
        const overridden = overrideKeys.has(
          permissionOverrideKey(role, permission),
        );
        cells.push({
          role,
          permission,
          scope: getRolePermissionScope(role, permission),
          defaultScope,
          overridden,
          description: PERMISSION_DESCRIPTIONS[permission],
        });
      }
    }

    return {
      message: 'RBAC permission matrix retrieved successfully',
      data: {
        roles: ALL_ROLES,
        permissions: ALL_PERMISSIONS,
        scopes: Object.values(PermissionScope),
        cells,
        overrideCount: rows.length,
      },
    };
  }

  async listOverrides() {
    const rows = await this.overrides.find({
      order: { role: 'ASC', permission: 'ASC' },
    });
    return {
      message: 'RBAC permission overrides retrieved successfully',
      data: rows.map((r) => ({
        id: r.id,
        role: r.role,
        permission: r.permission,
        scope: r.scope,
        defaultScope: getDefaultRolePermissionScope(r.role, r.permission),
        updatedByUserId: r.updatedByUserId,
        updatedAt: r.updatedAt,
      })),
    };
  }

  async upsertOverrides(actorId: string, dto: UpsertRbacMatrixOverridesDto) {
    const toClear: Array<{ role: UserRole; permission: Permission }> = [];
    const toUpsert: Array<{
      role: UserRole;
      permission: Permission;
      scope: PermissionScope;
    }> = [];

    for (const cell of dto.cells) {
      if (cell.clear) {
        toClear.push({ role: cell.role, permission: cell.permission });
        continue;
      }
      if (cell.scope === undefined) {
        throw new RbacMatrixInvalidException(
          `Cell ${cell.role}/${cell.permission} requires scope or clear=true`,
        );
      }
      toUpsert.push({
        role: cell.role,
        permission: cell.permission,
        scope: cell.scope,
      });
    }

    this.assertNoSuperAdminLockout(dto.cells);

    await this.dataSource.transaction(async (manager) => {
      if (toClear.length > 0) {
        await this.bulkDelete(manager, toClear);
      }
      if (toUpsert.length > 0) {
        await this.bulkUpsert(manager, toUpsert, actorId);
      }
    });

    await this.syncOverridesToMemory();

    this.audit.info({
      action: 'admin.rbac.matrix.update',
      outcome: 'success',
      actorId,
      resourceType: 'rbac_matrix',
      meta: {
        upserted: toUpsert.length,
        cleared: toClear.length,
        // logic sheet #43: record the new value of every changed cell (a cleared cell goes back to its default)
        cells: [
          ...toUpsert,
          ...toClear.map((c) => ({ ...c, scope: getDefaultRolePermissionScope(c.role, c.permission) })),
        ],
      },
    });

    const overrideCount = await this.overrides.count();
    return {
      message: 'RBAC permission matrix overrides updated',
      data: {
        upserted: toUpsert.length,
        cleared: toClear.length,
        overrideCount,
      },
    };
  }

  async resetAll(actorId: string) {
    await this.overrides.clear();
    clearRuntimePermissionOverrides();

    this.audit.info({
      action: 'admin.rbac.matrix.reset',
      outcome: 'success',
      actorId,
      resourceType: 'rbac_matrix',
    });

    return {
      message: 'RBAC permission matrix reset to defaults',
      data: { overrideCount: 0 },
    };
  }

  async syncOverridesToMemory(): Promise<void> {
    const rows = await this.overrides.find();
    const map = new Map<string, PermissionScope>();
    for (const row of rows) {
      map.set(permissionOverrideKey(row.role, row.permission), row.scope);
    }
    setRuntimePermissionOverrides(map);
  }

  private assertNoSuperAdminLockout(payload: RbacMatrixCellDto[]): void {
    for (const perm of SUPER_ADMIN_PROTECTED) {
      const payloadCell = payload.find(
        (c) => c.role === UserRole.SUPER_ADMIN && c.permission === perm,
      );

      let effectiveScope: PermissionScope;
      if (payloadCell) {
        if (payloadCell.clear) {
          effectiveScope = getDefaultRolePermissionScope(
            UserRole.SUPER_ADMIN,
            perm,
          );
        } else {
          if (payloadCell.scope === undefined) {
            throw new RbacMatrixInvalidException(
              `Cell SUPER_ADMIN/${perm} requires scope or clear=true`,
            );
          }
          effectiveScope = payloadCell.scope;
        }
      } else {
        effectiveScope = getRolePermissionScope(UserRole.SUPER_ADMIN, perm);
      }

      if (effectiveScope === PermissionScope.NONE) {
        throw new RbacMatrixLockoutException(
          `Cannot set SUPER_ADMIN.${perm} to NONE (self-lockout protection)`,
        );
      }
    }
  }

  private async bulkDelete(
    manager: EntityManager,
    cells: Array<{ role: UserRole; permission: Permission }>,
  ): Promise<void> {
    // Build OR of (role, permission) pairs — delta is small.
    const qb = manager
      .createQueryBuilder()
      .delete()
      .from(RbacPermissionOverride);

    const params: Record<string, string> = {};
    const clauses: string[] = [];
    cells.forEach((c, i) => {
      const roleKey = `role${i}`;
      const permKey = `perm${i}`;
      clauses.push(`(role = :${roleKey} AND permission = :${permKey})`);
      params[roleKey] = c.role;
      params[permKey] = c.permission;
    });
    qb.where(clauses.join(' OR '), params);
    await qb.execute();
  }

  private async bulkUpsert(
    manager: EntityManager,
    cells: Array<{
      role: UserRole;
      permission: Permission;
      scope: PermissionScope;
    }>,
    updatedByUserId: string,
  ): Promise<void> {
    const now = new Date();
    const values = cells.map((cell) => ({
      role: cell.role,
      permission: cell.permission,
      scope: cell.scope,
      updatedByUserId,
      updatedAt: now,
    }));

    await manager
      .createQueryBuilder()
      .insert()
      .into(RbacPermissionOverride)
      .values(values)
      .orUpdate(
        ['scope', 'updated_by_user_id', 'updated_at'],
        ['role', 'permission'],
      )
      .execute();
  }
}
