import { Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { AccountPendingActivationException, ForbiddenActionException, UserNotFoundException } from '../../common/errors/domain.exceptions';
import { PaginatedResult } from '../../common/pagination';
import { sessionPermissionGrants } from '../../common/rbac/role-permission.matrix';
import { User } from './entities/user.entity';
import { ListUsersFilter, UsersRepository } from './users.repository';

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  roles: UserRole[];
  fullName?: string | null;
  shopId?: string | null;
  status?: UserStatus;
  pendingRoles?: UserRole[] | null;
  referrerId?: string | null;
  referralCode?: string | null;
  mlmRank?: number;
  /** C3a: chosen region (default TW). */
  regionCode?: string;
}

export interface UpdateProfileInput {
  fullName?: string;
  avatarUrl?: string;
}

@Injectable()
export class UsersService {
  constructor(private readonly usersRepository: UsersRepository) {}

  async findById(id: string): Promise<User | null> {
    return this.usersRepository.findById(id);
  }

  /**
   * N1: the shop a STAFF account (WAREHOUSE / CS / ACCOUNTANT with users.shop_id) is bound to, or null when it works platform-wide
   * (platform staff without a shop, ADMIN, SUPER_ADMIN). A bound staff member reads and writes only that shop's resources, like a SELLER.
   * Single source of truth: every ALL / APPROVE scope check on a shop resource asks this before it lets the actor through.
   */
  async resolveStaffBoundShopId(actorId: string, actorRoles: UserRole[]): Promise<string | null> {
    if (actorRoles.some((r) => r === UserRole.ADMIN || r === UserRole.SUPER_ADMIN)) return null;
    const user = await this.usersRepository.findById(actorId);
    // fail closed: an actor that cannot be looked up gets no platform-wide access
    if (!user) throw new ForbiddenActionException();
    return user.shopId ?? null;
  }

  async findByIdOrFail(id: string): Promise<User> {
    const user = await this.usersRepository.findById(id);
    if (!user || user.status === UserStatus.DELETED) {
      throw new UserNotFoundException();
    }
    return user;
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findByEmail(email);
  }

  async findByIds(ids: string[]): Promise<User[]> {
    return this.usersRepository.findByIds(ids);
  }

  async findByReferralCode(code: string): Promise<User | null> {
    return this.usersRepository.findByReferralCode(code);
  }

  /** C3a: see UsersRepository.changeRegion. */
  async changeRegion(userId: string, to: string) {
    const result = await this.usersRepository.changeRegion(userId, to);
    if (!result) throw new UserNotFoundException();
    return result;
  }

  async updateWalletPinHash(userId: string, walletPinHash: string): Promise<void> {
    await this.usersRepository.updateWalletPinHash(userId, walletPinHash);
  }

  async updateReferralCode(userId: string, referralCode: string): Promise<User> {
    await this.usersRepository.updateReferralCode(userId, referralCode);
    return this.findByIdOrFail(userId);
  }

  async updateMlmRank(userId: string, mlmRank: number): Promise<User> {
    await this.usersRepository.updateMlmRank(userId, mlmRank);
    return this.findByIdOrFail(userId);
  }

  async updateReferralRateOverride(
    userId: string,
    referralRateOverride: string | null,
  ): Promise<User> {
    await this.usersRepository.updateReferralRateOverride(
      userId,
      referralRateOverride,
    );
    return this.findByIdOrFail(userId);
  }

  async updateConsecutiveQualifyingMonths(
    userId: string,
    months: number,
  ): Promise<void> {
    await this.usersRepository.updateConsecutiveQualifyingMonths(userId, months);
  }

  async findActiveByEmail(email: string): Promise<User | null> {
    return this.usersRepository.findByEmailAndStatus(
      email,
      UserStatus.ACTIVE,
    );
  }

  async existsByEmail(email: string): Promise<boolean> {
    const count = await this.usersRepository.countByEmailExcludingStatus(
      email,
      UserStatus.DELETED,
    );
    return count > 0;
  }

  /** True when a NEW registration with this e-mail must be refused (C4: an unclaimed sub-account does not block it). */
  async existsBlockingRegistration(email: string): Promise<boolean> {
    return (await this.usersRepository.countEmailBlockingRegistration(email)) > 0;
  }

  async createBuyer(input: CreateUserInput, manager?: EntityManager): Promise<User> {
    return this.usersRepository.insert({
      email: input.email,
      passwordHash: input.passwordHash,
      roles: input.roles,
      fullName: input.fullName ?? null,
      avatarUrl: null,
      status: UserStatus.ACTIVE,
      shopId: input.shopId ?? null,
      referrerId: input.referrerId ?? null,
      referralCode: input.referralCode ?? null,
      mlmRank: input.mlmRank ?? 0,
      regionCode: input.regionCode,
    }, manager);
  }

  async createStaff(input: CreateUserInput): Promise<User> {
    return this.usersRepository.insert({
      email: input.email,
      passwordHash: input.passwordHash,
      roles: input.roles,
      fullName: input.fullName ?? null,
      avatarUrl: null,
      status: input.status ?? UserStatus.ACTIVE,
      shopId: input.shopId ?? null,
      pendingRoles: input.pendingRoles ?? null,
    });
  }

  async save(user: User): Promise<User> {
    return this.usersRepository.save(user);
  }

  async listStaff(filter: {
    shopId?: string;
    role?: UserRole;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<User>> {
    return this.usersRepository.listStaff(filter);
  }

  async listPlatformStaff(filter: {
    status?: UserStatus;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<User>> {
    return this.usersRepository.listPlatformStaff(filter);
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<User> {
    const data: UpdateProfileInput = {};
    if (input.fullName !== undefined) {
      data.fullName = input.fullName;
    }
    if (input.avatarUrl !== undefined) {
      data.avatarUrl = input.avatarUrl;
    }
    await this.usersRepository.updateProfile(userId, data);
    return this.findByIdOrFail(userId);
  }

  async updatePasswordHashIfActive(userId: string, passwordHash: string): Promise<boolean> {
    return this.usersRepository.updatePasswordHashIfActive(userId, passwordHash);
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.usersRepository.updatePasswordHash(userId, passwordHash);
  }

  async updateEmail(userId: string, email: string): Promise<User> {
    await this.usersRepository.updateEmail(userId, email);
    return this.findByIdOrFail(userId);
  }

  async setStatus(userId: string, status: UserStatus): Promise<User> {
    const changed = await this.usersRepository.updateStatus(userId, status);
    if (!changed) {
      const current = await this.findByIdOrFail(userId); // 404 for an unknown / deleted account
      if (current.status === UserStatus.PENDING_ACTIVATION) throw new AccountPendingActivationException();
    }
    return this.findByIdOrFail(userId);
  }

  async softDelete(userId: string): Promise<User> {
    const user = await this.findByIdOrFail(userId);
    // Anonymize email to free the unique constraint for re-registration
    const anonymizedEmail = `deleted_${userId}@anon.local`;
    // C4: one transaction (children check, status, owner's counter); null = deleted by someone else meanwhile
    const done = await this.usersRepository.softDelete(userId, anonymizedEmail);
    if (!done) throw new UserNotFoundException();
    return { ...user, email: anonymizedEmail, status: UserStatus.DELETED };
  }

  async listCustomers(filter: ListUsersFilter): Promise<PaginatedResult<User>> {
    return this.usersRepository.listCustomers(filter);
  }

  async findActiveByRole(role: UserRole): Promise<User[]> {
    return this.usersRepository.findActiveByRole(role);
  }

  async findActiveUsersForRankReconcile(limit: number): Promise<User[]> {
    return this.usersRepository.findActiveForRankReconcile(limit);
  }

  async findActiveByShopAndRole(
    shopId: string,
    role: UserRole,
  ): Promise<User[]> {
    return this.usersRepository.findActiveByShopAndRole(shopId, role);
  }

  async countActive(): Promise<number> {
    return this.usersRepository.countActive();
  }

  async countActiveByRoles(roles: UserRole[]): Promise<number> {
    return this.usersRepository.countActiveByRoles(roles);
  }

  async countActiveByIds(ids: string[]): Promise<number> {
    return this.usersRepository.countActiveByIds(ids);
  }

  toProfile(user: User) {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: user.roles,
      pendingRoles: user.pendingRoles ?? null,
      shopId: user.shopId,
      referrerId: user.referrerId,
      referralCode: user.referralCode,
      mlmRank: user.mlmRank,
      referralRateOverride: user.referralRateOverride,
      hasWalletPin: Boolean(user.walletPinHash),
      regionCode: user.regionCode,
      // C4: where the account sits (null parent = a normal / root account); the counter is the live direct sub-accounts
      parentAccountId: user.parentAccountId ?? null,
      rootAccountId: user.rootAccountId ?? user.id,
      subAccountCount: user.subAccountCount ?? 0,
    };
  }

  /** `/users/me` — same as profile plus effective RBAC grants (incl. matrix overrides). */
  toOwnProfile(user: User) {
    return {
      ...this.toProfile(user),
      ...sessionPermissionGrants(user.roles),
    };
  }

  /**
   * Minimal session shape returned by login / refresh.
   * Only contains what the UI needs to render immediately after auth.
   * Extended profile fields (referralCode, mlmRank, referralRateOverride, etc.)
   * are fetched lazily via GET /users/me once the user navigates to those pages.
   */
  toLoginProfile(user: User) {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      avatarUrl: user.avatarUrl,
      status: user.status,
      roles: user.roles,
      shopId: user.shopId,
      hasWalletPin: Boolean(user.walletPinHash),
      ...sessionPermissionGrants(user.roles),
    };
  }
}
