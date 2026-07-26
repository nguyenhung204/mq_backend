import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { UserRole } from '../constants/user-role';
import { ForbiddenActionException } from '../errors/domain.exceptions';
import { AuthUser } from '../../modules/auth/strategies/jwt.strategy';

@Injectable()
export class SuperAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ user?: AuthUser }>();
    if (!request.user?.roles.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException('Super Admin access is required');
    }
    return true;
  }
}
