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

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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

    const allowed = required.every((permission) => {
      const scope = this.rbac.getScope(user.roles, permission);
      if (scope === PermissionScope.NONE) return false;
      // SEC-EDGE-01: APPROVE alone is maker/checker — not direct mutation.
      if (mutating && scope === PermissionScope.APPROVE) return false;
      return true;
    });
    if (!allowed) {
      throw new ForbiddenActionException();
    }
    return true;
  }
}
