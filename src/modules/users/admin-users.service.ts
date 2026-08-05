import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { NotificationType } from '../../common/constants/notification-type';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService } from '../../infra/mail/mail.service';
import { TokenService } from '../auth/token.service';
import { NotificationsService } from '../notifications/notifications.service';
import { UsersService } from './users.service';

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly notificationsService: NotificationsService,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
    private readonly rbac: RbacService,
  ) {}

  async listUsers(input: {
    actorRoles: UserRole[];
    status?: UserStatus.ACTIVE | UserStatus.LOCKED;
    q?: string;
    page: number;
    pageSize: number;
  }) {
    this.assertCan(input.actorRoles, Permission.VIEW_USERS);

    const result = await this.usersService.listCustomers({
      status: input.status,
      q: input.q,
      page: input.page,
      pageSize: input.pageSize,
    });

    return {
      message: 'Users retrieved successfully',
      data: toPaginatedData(
        result.items.map((user) => this.usersService.toProfile(user)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async lockUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    if (userId === actorId) {
      throw new ForbiddenActionException();
    }
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can lock another ADMIN; nobody can lock SUPER_ADMIN via this endpoint
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.LOCKED,
    );
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    try {
      await this.mailService.send({
        template: 'ACCOUNT_LOCKED',
        to: user.email,
        variables: { message: 'Your account has been locked' },
      });
    } catch {
      // Mail failure should not block the lock operation
    }
    await this.notificationsService.create({
      userId: user.id,
      title: 'Account locked',
      body: 'Your account has been locked by an administrator',
      type: NotificationType.ACCOUNT_LOCKED,
      meta: { userId: user.id },
    });

    this.events.emit('user.locked', {
      userId: user.id,
      actorId,
      lockedAt: new Date().toISOString(),
    });

    this.audit.info({
      action: 'admin.user.lock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Account locked successfully',
      data: {
        userId: updated.id,
        status: updated.status,
        notificationQueued: true,
      },
    };
  }

  async unlockUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can unlock another ADMIN; nobody can unlock SUPER_ADMIN via this endpoint
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.ACTIVE,
    );

    try {
      await this.mailService.send({
        template: 'ACCOUNT_UNLOCKED',
        to: user.email,
        variables: { message: 'Your account has been unlocked' },
      });
    } catch {
      // Mail failure should not block the unlock operation
    }
    await this.notificationsService.create({
      userId: user.id,
      title: 'Account unlocked',
      body: 'Your account has been unlocked',
      type: NotificationType.ACCOUNT_UNLOCKED,
      meta: { userId: user.id },
    });

    this.events.emit('user.unlocked', {
      userId: user.id,
      actorId,
    });

    this.audit.info({
      action: 'admin.user.unlock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Account unlocked successfully',
      data: {
        userId: updated.id,
        status: updated.status,
        notificationQueued: true,
      },
    };
  }

  async deleteUser(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.DELETE_ACCOUNT);
    if (userId === actorId) {
      throw new ForbiddenActionException();
    }
    const user = await this.usersService.findByIdOrFail(userId);
    // Only SUPER_ADMIN can delete another ADMIN; nobody can delete SUPER_ADMIN
    if (user.roles?.includes(UserRole.SUPER_ADMIN)) {
      throw new ForbiddenActionException();
    }
    if (
      user.roles?.includes(UserRole.ADMIN) &&
      !actorRoles.includes(UserRole.SUPER_ADMIN)
    ) {
      throw new ForbiddenActionException();
    }
    const email = user.email;

    await this.usersService.softDelete(user.id);
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    try {
      await this.mailService.send({
        template: 'ACCOUNT_DELETED',
        to: email,
        variables: { message: 'Your account has been deleted' },
      });
    } catch {
      // Mail failure should not block the delete operation
    }
    await this.notificationsService.create({
      userId: user.id,
      title: 'Account deleted',
      body: 'Your account has been removed from the system',
      type: NotificationType.ACCOUNT_DELETED,
      meta: { userId: user.id },
    });

    this.events.emit('user.deleted', {
      userId: user.id,
      email,
      actorId,
    });

    this.audit.info({
      action: 'admin.user.delete',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
      meta: { email },
    });

    return {
      message: 'Account deleted successfully',
      data: null,
    };
  }

  private assertCan(roles: UserRole[], permission: Permission): void {
    if (!this.rbac.can(roles, permission)) {
      throw new ForbiddenActionException();
    }
  }
}
