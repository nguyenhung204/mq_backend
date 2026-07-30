import { Injectable } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { NotificationType } from '../../common/constants/notification-type';
import { Permission } from '../../common/constants/permissions';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  EmailAlreadyInUseException,
  ForbiddenActionException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService, MailTemplate } from '../../infra/mail/mail.service';
import { PasswordService } from '../auth/password.service';
import { TokenService } from '../auth/token.service';
import { NotificationsService } from '../notifications/notifications.service';
import { User } from './entities/user.entity';
import {
  actorIsSuperAdmin,
  applyPendingApproval,
  applyRolesImmediately,
  approvePendingRoles,
  assertNoPrivilegeEscalation,
  rejectPendingRoles,
} from './staff-dual-control';
import { UsersService } from './users.service';

const PLATFORM_ROLES = new Set<UserRole>([UserRole.ADMIN]);

@Injectable()
export class PlatformStaffService {
  constructor(
    private readonly usersService: UsersService,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly notificationsService: NotificationsService,
    private readonly audit: AuditLogger,
    private readonly rbac: RbacService,
  ) {}

  async create(
    actorId: string,
    actorRoles: UserRole[],
    input: { email: string; fullName?: string; roles: UserRole[] },
  ) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    this.assertPlatformRoles(input.roles);
    assertNoPrivilegeEscalation(actorRoles, input.roles);

    const email = input.email.toLowerCase();
    if (await this.usersService.existsByEmail(email)) {
      throw new EmailAlreadyInUseException();
    }

    const temporaryPassword = this.generateTempPassword();
    const passwordHash = await this.passwordService.hash(temporaryPassword);
    const asSuperAdmin = actorIsSuperAdmin(actorRoles);

    const user = await this.usersService.createStaff({
      email,
      passwordHash,
      roles: asSuperAdmin ? input.roles : [],
      pendingRoles: asSuperAdmin ? null : input.roles,
      status: asSuperAdmin ? UserStatus.ACTIVE : UserStatus.PENDING,
      fullName: input.fullName ?? null,
      shopId: null,
    });

    if (asSuperAdmin) {
      await this.notifyActivated(user, temporaryPassword);
    }

    this.audit.info({
      action: 'admin.platform_staff.create',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
      meta: {
        roles: user.roles,
        pendingRoles: user.pendingRoles,
        status: user.status,
      },
    });

    return {
      message: asSuperAdmin
        ? 'Platform staff created successfully'
        : 'Platform staff created and pending Super Admin approval',
      data: {
        user: this.usersService.toProfile(user),
        temporaryPassword: asSuperAdmin ? temporaryPassword : undefined,
      },
    };
  }

  async list(
    actorRoles: UserRole[],
    input: { status?: UserStatus; q?: string; page: number; pageSize: number },
  ) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    const result = await this.usersService.listPlatformStaff(input);
    return {
      message: 'Platform staff retrieved successfully',
      data: toPaginatedData(
        result.items.map((u) => this.usersService.toProfile(u)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async updateRoles(
    actorId: string,
    actorRoles: UserRole[],
    userId: string,
    input: { roles: UserRole[] },
  ) {
    this.assertCan(actorRoles, Permission.ASSIGN_ROLES);
    this.assertPlatformRoles(input.roles);
    assertNoPrivilegeEscalation(actorRoles, input.roles);

    const user = await this.requirePlatformAdmin(userId);
    const asSuperAdmin = actorIsSuperAdmin(actorRoles);

    if (asSuperAdmin) {
      applyRolesImmediately(user, input.roles);
      const saved = await this.usersService.save(user);
      await this.tokenService.revokeAllUserRefreshTokens(saved.id);
      this.audit.info({
        action: 'admin.platform_staff.assign_roles',
        outcome: 'success',
        actorId,
        resourceType: 'user',
        resourceId: saved.id,
        meta: { roles: saved.roles },
      });
      return {
        message: 'Platform staff roles updated successfully',
        data: this.usersService.toProfile(saved),
      };
    }

    applyPendingApproval(user, input.roles);
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);
    this.audit.info({
      action: 'admin.platform_staff.assign_roles',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: { pendingRoles: saved.pendingRoles, status: saved.status },
    });
    return {
      message: 'Platform staff role change submitted for Super Admin approval',
      data: this.usersService.toProfile(saved),
    };
  }

  async approve(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertSuperAdmin(actorRoles);
    const user = await this.requirePlatformAdmin(userId);
    if (!approvePendingRoles(user)) {
      throw new ForbiddenActionException('No pending role change to approve');
    }
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);
    this.audit.info({
      action: 'admin.platform_staff.approve',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: { roles: saved.roles },
    });
    return {
      message: 'Platform staff role change approved',
      data: this.usersService.toProfile(saved),
    };
  }

  async reject(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertSuperAdmin(actorRoles);
    const user = await this.requirePlatformAdmin(userId);
    if (!user.pendingRoles?.length && user.status !== UserStatus.PENDING) {
      throw new ForbiddenActionException('No pending role change to reject');
    }
    const outcome = rejectPendingRoles(user);
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);
    this.audit.info({
      action: 'admin.platform_staff.reject',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: { outcome, status: saved.status },
    });
    return {
      message:
        outcome === 'delete'
          ? 'Pending platform staff rejected and deleted'
          : 'Platform staff role change rejected',
      data: outcome === 'delete' ? null : this.usersService.toProfile(saved),
    };
  }

  private async requirePlatformAdmin(userId: string): Promise<User> {
    const user = await this.usersService.findByIdOrFail(userId);
    if (user.shopId) {
      throw new UserNotFoundException();
    }
    if (user.roles.includes(UserRole.SUPER_ADMIN)) {
      throw new UserNotFoundException();
    }
    const pool = [...user.roles, ...(user.pendingRoles ?? [])];
    if (!pool.includes(UserRole.ADMIN)) {
      throw new UserNotFoundException();
    }
    return user;
  }

  private assertPlatformRoles(roles: UserRole[]): void {
    if (!roles.length) {
      throw new ForbiddenActionException('At least one role is required');
    }
    for (const role of roles) {
      if (!PLATFORM_ROLES.has(role)) {
        throw new ForbiddenActionException(
          'Only ADMIN role can be assigned to platform staff',
        );
      }
    }
  }

  private async notifyActivated(user: User, temporaryPassword: string) {
    await this.notificationsService.create({
      userId: user.id,
      title: 'Platform admin account',
      body: 'Your platform admin account is active',
      type: NotificationType.PLATFORM_ADMIN_ACCOUNT,
      meta: { userId: user.id },
    });
    try {
      await this.mailService.send({
        template: 'STAFF_ROLE_ASSIGNED' as MailTemplate,
        to: user.email,
        variables: {
          fullName: user.fullName ?? user.email,
          shopName: 'MQ Platform',
          role: UserRole.ADMIN,
          roleLabel: 'Admin',
          temporaryPassword,
          message: `Your platform admin account is ready. Temporary password: ${temporaryPassword}`,
        },
      });
    } catch (err) {
      this.audit.error({
        action: 'admin.platform_staff.notify_mail',
        outcome: 'failure',
        resourceType: 'user',
        resourceId: user.id,
        reason: 'Failed to send platform staff email',
        err,
      });
    }
  }

  private generateTempPassword(): string {
    return randomBytes(9).toString('base64url').slice(0, 12);
  }

  private assertCan(roles: UserRole[], permission: Permission): void {
    if (!this.rbac.can(roles, permission)) {
      throw new ForbiddenActionException();
    }
  }

  private assertSuperAdmin(roles: UserRole[]): void {
    if (!actorIsSuperAdmin(roles)) {
      throw new ForbiddenActionException(
        'Only Super Admin can approve or reject platform staff changes',
      );
    }
  }
}
