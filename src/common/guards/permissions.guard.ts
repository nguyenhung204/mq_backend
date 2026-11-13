import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permission, PermissionScope } from '../constants/permissions';
import { ForbiddenActionException } from '../errors/domain.exceptions';
import { RbacService } from '../rbac/rbac.service';
import { AuthUser } from '../../modules/auth/strategies/jwt.strategy';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import {
  APPROVAL_ACTION_KEY,
  SCOPED_ADMIN_ROUTE_KEY,
} from '../decorators/approval-action.decorator';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isAdminController(controller: unknown): boolean {
  const path: unknown = Reflect.getMetadata('path', controller as object);
  const first = Array.isArray(path) ? path[0] : path;
  return (
    typeof first === 'string' &&
    (first === 'admin' || first.replace(/^\/+/, '').startsWith('admin/'))
  );
}

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rbac: RbacService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<Permission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!required || required.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest<{
      user?: AuthUser;
      method?: string;
    }>();
    const user = request.user;
    if (!user) {
      throw new ForbiddenActionException();
    }

    const mutating = MUTATING_METHODS.has((request.method ?? 'GET').toUpperCase());
    const targets = [context.getHandler(), context.getClass()];
    // APPROVE scope may write only on routes explicitly marked as approval actions.
    const approvalAllowed =
      this.reflector.getAllAndOverride<boolean | undefined>(
        APPROVAL_ACTION_KEY,
        targets,
      ) === true;
    // /admin/* needs ALL or APPROVE unless the handler is explicitly scoped.
    const staffOnly =
      isAdminController(context.getClass()) &&
      !this.reflector.getAllAndOverride<boolean | undefined>(
        SCOPED_ADMIN_ROUTE_KEY,
        targets,
      );

    const allowed = required.every((permission) => {
      const scope = this.rbac.getScope(user.roles, permission);
      if (scope === PermissionScope.NONE) return false;
      // SEC-EDGE-01: APPROVE alone is maker/checker — not direct mutation.
      if (mutating && scope === PermissionScope.APPROVE && !approvalAllowed) {
        return false;
      }
      // SELF (BUYER) is never enough on /admin/*; SHOP (SELLER desk) only on
      // handlers marked @ScopedAdminRoute.
      if (scope === PermissionScope.SELF && isAdminController(context.getClass())) {
        return false;
      }
      if (staffOnly && scope === PermissionScope.SHOP) {
        return false;
      }
      return true;
    });
    if (!allowed) {
      throw new ForbiddenActionException();
    }
    return true;
  }
}
