import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Permission } from '../constants/permissions';
import { ForbiddenActionException } from '../errors/domain.exceptions';
import { RbacService } from '../rbac/rbac.service';
import { AuthUser } from '../../modules/auth/strategies/jwt.strategy';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';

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

    const request = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    const user = request.user;
    if (!user) {
      throw new ForbiddenActionException();
    }

    const allowed = required.every((permission) =>
      this.rbac.can(user.roles, permission),
    );
    if (!allowed) {
      throw new ForbiddenActionException();
    }
    return true;
  }
}
