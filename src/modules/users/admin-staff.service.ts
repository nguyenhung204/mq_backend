import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { randomBytes } from 'crypto';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Repository } from 'typeorm';
import { NotificationType } from '../../common/constants/notification-type';
import { Permission } from '../../common/constants/permissions';
import { ShopStatus } from '../../common/constants/shop-status';
import {
  isShopStaffRole,
  staffRoleLabel,
  UserRole,
} from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  EmailAlreadyInUseException,
  ForbiddenActionException,
  ShopNotApprovedException,
  ShopNotFoundException,
  UserNotFoundException,
} from '../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../common/pagination';
import { RbacService } from '../../common/rbac/rbac.service';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { MailService, MailTemplate } from '../../infra/mail/mail.service';
import { PasswordService } from '../auth/password.service';
import { TokenService } from '../auth/token.service';
import { NotificationCenter } from '../notifications/notification-center.service';
import { Shop } from '../shops/entities/shop.entity';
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

@Injectable()
export class AdminStaffService {
  constructor(
    private readonly usersService: UsersService,
    @InjectRepository(Shop)
    private readonly shopsOrm: Repository<Shop>,
    private readonly passwordService: PasswordService,
    private readonly tokenService: TokenService,
    private readonly mailService: MailService,
    private readonly notificationCenter: NotificationCenter,
    private readonly events: EventEmitter2,
    private readonly audit: AuditLogger,
    private readonly rbac: RbacService,
  ) {}

  async createStaff(
    actorId: string,
    actorRoles: UserRole[],
    input: {
      email: string;
      fullName?: string;
      role: UserRole;
      shopId: string;
    },
  ) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    this.assertCanAssignStaffRoles(actorRoles, [input.role]);
    assertNoPrivilegeEscalation(actorRoles, [input.role]);

    const shop = await this.assertAssignableShop(input.shopId);
    const email = input.email.toLowerCase();
    const existingUser = await this.usersService.findByEmail(email);

    if (existingUser) {
      // Allow promoting existing BUYER to shop staff
      if (
        existingUser.roles.length === 1 &&
        existingUser.roles.includes(UserRole.BUYER) &&
        !existingUser.shopId
      ) {
        return this.promoteToStaff(
          actorId,
          actorRoles,
          existingUser,
          input.role,
          shop,
        );
      }
      throw new EmailAlreadyInUseException();
    }

    const temporaryPassword = this.generateTempPassword();
    const passwordHash = await this.passwordService.hash(temporaryPassword);
    const asSuperAdmin = actorIsSuperAdmin(actorRoles);

    const user = await this.usersService.createStaff({
      email,
      passwordHash,
      roles: asSuperAdmin ? [input.role] : [],
      pendingRoles: asSuperAdmin ? null : [input.role],
      status: asSuperAdmin ? UserStatus.ACTIVE : UserStatus.PENDING,
      fullName: input.fullName ?? null,
      shopId: shop.id,
    });

    if (asSuperAdmin) {
      await this.notifyRoleAssignment({
        user,
        shopName: shop.name,
        roles: user.roles,
        temporaryPassword,
      });
    }

    this.audit.info({
      action: 'admin.staff.create',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
      meta: {
        shopId: shop.id,
        roles: user.roles,
        pendingRoles: user.pendingRoles,
        status: user.status,
      },
    });

    return {
      message: asSuperAdmin
        ? 'Staff account created successfully'
        : 'Staff account created and pending Super Admin approval',
      data: {
        user: this.usersService.toProfile(user),
        passwordEmailed: asSuperAdmin,
      },
    };
  }

  async listStaff(
    actorRoles: UserRole[],
    input: {
      shopId?: string;
      role?: UserRole;
      q?: string;
      page: number;
      pageSize: number;
    },
  ) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    if (input.role) {
      this.assertListRoleFilter(input.role);
    }

    const result = await this.usersService.listStaff(input);
    return {
      message: 'Staff retrieved successfully',
      data: toPaginatedData(
        result.items.map((user) => this.usersService.toProfile(user)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async updateRoles(
    actorId: string,
    actorRoles: UserRole[],
    userId: string,
    input: { roles: UserRole[]; shopId?: string },
  ) {
    this.assertCan(actorRoles, Permission.ASSIGN_ROLES);
    this.assertCanAssignStaffRoles(actorRoles, input.roles);
    assertNoPrivilegeEscalation(actorRoles, input.roles);

    // If user is a plain BUYER without shopId, promote them to staff
    const rawUser = await this.usersService.findByIdOrFail(userId);
    if (
      !rawUser.shopId &&
      rawUser.roles.length === 1 &&
      rawUser.roles.includes(UserRole.BUYER) &&
      input.shopId &&
      input.roles.length > 0
    ) {
      const shop = await this.assertAssignableShop(input.shopId);
      return this.promoteToStaff(
        actorId,
        actorRoles,
        rawUser,
        input.roles[0],
        shop,
      );
    }

    const user = await this.requireShopStaff(userId);
    if (!user.shopId && !input.shopId) {
      throw new ForbiddenActionException('shopId is required for shop staff');
    }

    const shopId = input.shopId ?? user.shopId!;
    const shop = await this.assertAssignableShop(shopId);
    user.shopId = shop.id;

    const asSuperAdmin = actorIsSuperAdmin(actorRoles);
    if (asSuperAdmin) {
      applyRolesImmediately(user, input.roles);
      const saved = await this.usersService.save(user);
      await this.tokenService.revokeAllUserRefreshTokens(saved.id);
      await this.notifyRoleAssignment({
        user: saved,
        shopName: shop.name,
        roles: saved.roles,
      });
      this.audit.info({
        action: 'admin.staff.assign_roles',
        outcome: 'success',
        actorId,
        resourceType: 'user',
        resourceId: saved.id,
        meta: { shopId: shop.id, roles: saved.roles },
      });
      return {
        message: 'Staff roles updated successfully',
        data: this.usersService.toProfile(saved),
      };
    }

    applyPendingApproval(user, input.roles);
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);
    this.audit.info({
      action: 'admin.staff.assign_roles',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: {
        shopId: shop.id,
        pendingRoles: saved.pendingRoles,
        status: saved.status,
      },
    });
    return {
      message: 'Staff role change submitted for Super Admin approval',
      data: this.usersService.toProfile(saved),
    };
  }

  async approveStaff(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertSuperAdmin(actorRoles);
    const user = await this.requireShopStaff(userId);
    if (!approvePendingRoles(user)) {
      throw new ForbiddenActionException('No pending role change to approve');
    }
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);

    if (saved.shopId) {
      const shop = await this.assertAssignableShop(saved.shopId);
      await this.notifyRoleAssignment({
        user: saved,
        shopName: shop.name,
        roles: saved.roles,
      });
    }

    this.audit.info({
      action: 'admin.staff.approve',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: { roles: saved.roles },
    });

    return {
      message: 'Staff role change approved',
      data: this.usersService.toProfile(saved),
    };
  }

  async rejectStaff(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertSuperAdmin(actorRoles);
    const user = await this.requireShopStaff(userId);
    if (!user.pendingRoles?.length && user.status !== UserStatus.PENDING) {
      throw new ForbiddenActionException('No pending role change to reject');
    }
    const outcome = rejectPendingRoles(user);
    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);

    this.audit.info({
      action: 'admin.staff.reject',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: { outcome, status: saved.status },
    });

    return {
      message:
        outcome === 'delete'
          ? 'Pending staff account rejected and deleted'
          : 'Staff role change rejected',
      data: outcome === 'delete' ? null : this.usersService.toProfile(saved),
    };
  }

  async lockStaff(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    const user = await this.requireShopStaff(userId);
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.LOCKED,
    );
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_LOCKED,
      meta: { shopId: user.shopId!, userId: user.id },
      context: {
        userId: user.id,
        shopId: user.shopId ?? undefined,
        title: 'Account locked',
        body: 'Your staff account has been locked by an administrator',
      },
    });
    await this.sendMailSafe({
      action: 'admin.staff.lock_mail',
      userId: user.id,
      template: 'ACCOUNT_LOCKED',
      to: user.email,
      variables: { message: 'Your staff account has been locked' },
    });

    this.audit.info({
      action: 'admin.staff.lock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Staff account locked successfully',
      data: { userId: updated.id, status: updated.status },
    };
  }

  async unlockStaff(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    const user = await this.requireShopStaff(userId);
    const updated = await this.usersService.setStatus(
      user.id,
      UserStatus.ACTIVE,
    );

    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_UNLOCKED,
      meta: { shopId: user.shopId!, userId: user.id },
      context: {
        userId: user.id,
        shopId: user.shopId ?? undefined,
        title: 'Account unlocked',
        body: 'Your staff account has been unlocked',
      },
    });
    await this.sendMailSafe({
      action: 'admin.staff.unlock_mail',
      userId: user.id,
      template: 'ACCOUNT_UNLOCKED',
      to: user.email,
      variables: { message: 'Your staff account has been unlocked' },
    });

    this.audit.info({
      action: 'admin.staff.unlock',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
    });

    return {
      message: 'Staff account unlocked successfully',
      data: { userId: updated.id, status: updated.status },
    };
  }

  async deleteStaff(actorId: string, actorRoles: UserRole[], userId: string) {
    this.assertCan(actorRoles, Permission.MANAGE_STAFF);
    const user = await this.requireShopStaff(userId);
    const email = user.email;

    await this.usersService.softDelete(user.id);
    await this.tokenService.revokeAllUserRefreshTokens(user.id);

    await this.notificationCenter.dispatch({
      type: NotificationType.ACCOUNT_DELETED,
      meta: { shopId: user.shopId!, userId: user.id },
      context: {
        userId: user.id,
        shopId: user.shopId ?? undefined,
        title: 'Account deleted',
        body: 'Your staff account has been removed from the system',
      },
    });
    await this.sendMailSafe({
      action: 'admin.staff.delete_mail',
      userId: user.id,
      template: 'ACCOUNT_DELETED',
      to: email,
      variables: { message: 'Your staff account has been deleted' },
    });

    this.events.emit('user.deleted', { userId: user.id, email, actorId });

    this.audit.info({
      action: 'admin.staff.delete',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: user.id,
      meta: {
        email,
        // C4: a deleted sub-account gives its slot back to the owner (same transaction as the delete)
        ...(user.parentAccountId
          ? { parentAccountId: user.parentAccountId, subAccountSlotReleased: true }
          : {}),
      },
    });

    return {
      message: 'Staff account deleted successfully',
      data: null,
    };
  }

  private async requireShopStaff(userId: string): Promise<User> {
    const user = await this.usersService.findByIdOrFail(userId);
    const rolePool = [
      ...user.roles,
      ...(user.pendingRoles ?? []),
    ];
    if (!user.shopId || !rolePool.some(isShopStaffRole)) {
      // Pending create may have empty roles but pendingRoles + shopId
      if (
        user.shopId &&
        user.status === UserStatus.PENDING &&
        (user.pendingRoles ?? []).some(isShopStaffRole)
      ) {
        return user;
      }
      throw new UserNotFoundException();
    }
    return user;
  }

  private async assertAssignableShop(shopId: string) {
    const shop = await this.shopsOrm.findOne({ where: { id: shopId } });
    if (!shop) throw new ShopNotFoundException();
    if (shop.status !== ShopStatus.APPROVED || shop.isSuspended) {
      throw new ShopNotApprovedException();
    }
    return shop;
  }

  /**
   * Promote an existing BUYER user to shop staff.
   * Adds the staff role (keeping BUYER), assigns shopId, notifies.
   */
  private async promoteToStaff(
    actorId: string,
    actorRoles: UserRole[],
    user: User,
    role: UserRole,
    shop: Shop,
  ) {
    const asSuperAdmin = actorIsSuperAdmin(actorRoles);

    user.shopId = shop.id;
    if (asSuperAdmin) {
      if (!user.roles.includes(role)) {
        user.roles = [...user.roles, role];
      }
    } else {
      user.pendingRoles = [role];
    }

    const saved = await this.usersService.save(user);
    await this.tokenService.revokeAllUserRefreshTokens(saved.id);

    if (asSuperAdmin) {
      await this.notifyRoleAssignment({
        user: saved,
        shopName: shop.name,
        roles: saved.roles,
      });
    }

    this.audit.info({
      action: 'admin.staff.create',
      outcome: 'success',
      actorId,
      resourceType: 'user',
      resourceId: saved.id,
      meta: {
        shopId: shop.id,
        roles: saved.roles,
        pendingRoles: saved.pendingRoles,
        promotedFromBuyer: true,
      },
    });

    return {
      message: asSuperAdmin
        ? 'Existing user promoted to shop staff successfully'
        : 'Staff role pending Super Admin approval',
      data: {
        user: this.usersService.toProfile(saved),
      },
    };
  }

  private assertListRoleFilter(role: UserRole): void {
    const allowed = new Set<UserRole>([
      UserRole.BUYER,
      UserRole.WAREHOUSE,
      UserRole.CS,
      UserRole.ACCOUNTANT,
    ]);
    if (!allowed.has(role)) {
      throw new ForbiddenActionException(
        'role filter must be BUYER, WAREHOUSE, CS, or ACCOUNTANT',
      );
    }
  }

  private assertCanAssignStaffRoles(
    actorRoles: UserRole[],
    roles: UserRole[],
  ): void {
    if (!roles.length) {
      throw new ForbiddenActionException('At least one staff role is required');
    }
    for (const role of roles) {
      if (!isShopStaffRole(role)) {
        throw new ForbiddenActionException(
          'Only WAREHOUSE, CS, or ACCOUNTANT roles can be assigned to shop staff',
        );
      }
    }
    // Admin has APPROVE on ASSIGN_ROLES — still allowed for staff roles only (above).
    // SuperAdmin has ALL — same staff-only policy for this MVP.
    if (!this.rbac.can(actorRoles, Permission.ASSIGN_ROLES)) {
      // create uses MANAGE_STAFF; role check still validates staff roles
      if (!this.rbac.can(actorRoles, Permission.MANAGE_STAFF)) {
        throw new ForbiddenActionException();
      }
    }
  }

  private async notifyRoleAssignment(input: {
    user: User;
    shopName: string;
    roles: UserRole[];
    temporaryPassword?: string;
  }) {
    const primary =
      input.roles.find(isShopStaffRole) ?? input.roles[0] ?? UserRole.WAREHOUSE;
    const roleLabel = staffRoleLabel(primary);
    const passwordHint = input.temporaryPassword
      ? ` Mật khẩu tạm: ${input.temporaryPassword}`
      : '';

    await this.notificationCenter.dispatch({
      type: NotificationType.STAFF_ROLE_ASSIGNED,
      meta: { shopId: input.user.shopId!, userId: input.user.id },
      context: {
        userId: input.user.id,
        shopId: input.user.shopId ?? undefined,
        title: 'Gán vai trò nhân viên shop',
        body: `Bạn đang làm việc cho shop ${input.shopName} với vai trò ${roleLabel}.`,
      },
    });

    await this.sendMailSafe({
      action: 'admin.staff.assign_roles_mail',
      userId: input.user.id,
      template: 'STAFF_ROLE_ASSIGNED',
      to: input.user.email,
      variables: {
        fullName: input.user.fullName ?? input.user.email,
        shopName: input.shopName,
        role: primary,
        roleLabel,
        temporaryPassword: input.temporaryPassword ?? '',
        message: `Bạn được gán vai trò ${roleLabel} tại shop ${input.shopName}.${passwordHint}`,
      },
    });
  }

  private async sendMailSafe(input: {
    action: string;
    userId: string;
    template: MailTemplate;
    to: string;
    variables: Record<string, string>;
  }): Promise<void> {
    try {
      await this.mailService.send({
        template: input.template,
        to: input.to,
        variables: input.variables,
      });
    } catch (err) {
      this.audit.error({
        action: input.action,
        outcome: 'failure',
        resourceType: 'user',
        resourceId: input.userId,
        reason: 'Failed to send staff notification email',
        meta: { template: input.template, to: input.to },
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
        'Only Super Admin can approve or reject staff role changes',
      );
    }
  }
}
