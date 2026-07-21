import { Injectable } from '@nestjs/common';
import { Permission, PermissionScope } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import {
  canApproveOnly,
  getRolePermissionScope,
  hasPermission,
  resolvePermissionScope,
} from './role-permission.matrix';

@Injectable()
export class RbacService {
  getScope(roles: UserRole[], permission: Permission): PermissionScope {
    return resolvePermissionScope(roles, permission);
  }

  getRoleScope(role: UserRole, permission: Permission): PermissionScope {
    return getRolePermissionScope(role, permission);
  }

  can(roles: UserRole[], permission: Permission): boolean {
    return hasPermission(roles, permission);
  }

  isApproveOnly(roles: UserRole[], permission: Permission): boolean {
    return canApproveOnly(roles, permission);
  }

  isSelfScoped(roles: UserRole[], permission: Permission): boolean {
    return this.getScope(roles, permission) === PermissionScope.SELF;
  }

  isShopScoped(roles: UserRole[], permission: Permission): boolean {
    return this.getScope(roles, permission) === PermissionScope.SHOP;
  }
}
