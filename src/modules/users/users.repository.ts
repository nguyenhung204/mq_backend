import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { SubAccountHasChildrenException } from '../../common/errors/domain.exceptions';
import { User } from './entities/user.entity';
import { releaseSubAccountSlot, revokePendingInvites } from './sub-account-counter';

export interface InsertUserData {
  email: string;
  passwordHash: string;
  roles: UserRole[];
  fullName?: string | null;
  avatarUrl?: string | null;
  status?: UserStatus;
  shopId?: string | null;
  pendingRoles?: UserRole[] | null;
  referrerId?: string | null;
  referralCode?: string | null;
  mlmRank?: number;
  regionCode?: string;
}

export interface ListUsersFilter extends PaginationInput {
  status?: UserStatus.ACTIVE | UserStatus.LOCKED | UserStatus.PENDING_ACTIVATION;
  q?: string;
  includeStaff?: boolean;
}
import { assertWalletSettled } from '../wallet/wallet-closure';

@Injectable()
export class UsersRepository {
  constructor(
    @InjectRepository(User)
    private readonly orm: Repository<User>,
  ) {}

  async findById(id: string): Promise<User | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findByIds(ids: string[]): Promise<User[]> {
    if (ids.length === 0) return [];
    return this.orm.find({ where: { id: In(ids) } });
  }

  async findByEmail(email: string): Promise<User | null> {
    return this.orm.findOne({
      where: { email: email.toLowerCase() },
    });
  }

  async findByEmailAndStatus(
    email: string,
    status: UserStatus,
  ): Promise<User | null> {
    return this.orm.findOne({
      where: {
        email: email.toLowerCase(),
        status,
      },
    });
  }

  async countByEmailExcludingStatus(
    email: string,
    excludedStatus: UserStatus,
  ): Promise<number> {
    return this.orm
      .createQueryBuilder('user')
      .where('user.email = :email', { email: email.toLowerCase() })
      .andWhere('user.status != :excludedStatus', { excludedStatus })
      .getCount();
  }

  /**
   * Accounts that make an e-mail unavailable to a NEW registration: everything except deleted ones and sub-accounts that
   * nobody has claimed yet (C4: those are claimed or replaced by the registration itself, after OTP proof of the mailbox).
   */
  async countEmailBlockingRegistration(email: string): Promise<number> {
    return this.orm
      .createQueryBuilder('user')
      .where('user.email = :email', { email: email.toLowerCase() })
      .andWhere('user.status NOT IN (:...free)', {
        free: [UserStatus.DELETED, UserStatus.PENDING_ACTIVATION],
      })
      .getCount();
  }

  async insert(data: InsertUserData, manager?: EntityManager): Promise<User> {
    const orm = manager ? manager.getRepository(User) : this.orm;
    const user = orm.create({
      email: data.email.toLowerCase(),
      passwordHash: data.passwordHash,
      fullName: data.fullName ?? null,
      avatarUrl: data.avatarUrl ?? null,
      status: data.status ?? UserStatus.ACTIVE,
      roles: data.roles,
      pendingRoles: data.pendingRoles ?? null,
      shopId: data.shopId ?? null,
      referrerId: data.referrerId ?? null,
      referralCode: data.referralCode ?? null,
      walletPinHash: null,
      mlmRank: data.mlmRank ?? 0,
      consecutiveQualifyingMonths: 0,
      ...(data.regionCode ? { regionCode: data.regionCode } : {}),
    });
    return orm.save(user);
  }

  /**
   * C3a: change the region the user has chosen. One transaction with a row lock, so concurrent changes are
   * serialised and each one reports the value it really replaced (`from`); only that column is written (no
   * stale save of the whole entity). Returns null when the user does not exist.
   */
  async changeRegion(
    userId: string,
    to: string,
  ): Promise<{ from: string; to: string; changed: boolean } | null> {
    return this.orm.manager.transaction(async (m) => {
      const locked = await m
        .getRepository(User)
        .createQueryBuilder('u')
        .setLock('pessimistic_write')
        .where('u.id = :id AND u.status <> :deleted', {
          id: userId,
          deleted: UserStatus.DELETED,
        })
        .getOne();
      if (!locked) return null;
      const from = locked.regionCode;
      if (from === to) return { from, to, changed: false };
      await m.query('UPDATE users SET region_code = $1 WHERE id = $2', [to, userId]); // the only writer (see User.regionCode)
      return { from, to, changed: true };
    });
  }

  async findByReferralCode(code: string): Promise<User | null> {
    return this.orm.findOne({
      where: { referralCode: code.toUpperCase() },
    });
  }

  async updateWalletPinHash(
    userId: string,
    walletPinHash: string,
  ): Promise<void> {
    await this.orm.update({ id: userId }, { walletPinHash });
  }

  async updateReferralCode(
    userId: string,
    referralCode: string,
  ): Promise<void> {
    await this.orm.update(
      { id: userId },
      { referralCode: referralCode.toUpperCase() },
    );
  }

  async updateMlmRank(userId: string, mlmRank: number): Promise<void> {
    await this.orm.update({ id: userId }, { mlmRank });
  }

  async updateReferralRateOverride(
    userId: string,
    referralRateOverride: string | null,
  ): Promise<void> {
    await this.orm.update({ id: userId }, { referralRateOverride });
  }

  async updateConsecutiveQualifyingMonths(
    userId: string,
    months: number,
  ): Promise<void> {
    await this.orm.update(
      { id: userId },
      { consecutiveQualifyingMonths: months },
    );
  }

  async referralCodeExists(code: string): Promise<boolean> {
    const count = await this.orm.count({
      where: { referralCode: code.toUpperCase() },
    });
    return count > 0;
  }

  async save(user: User): Promise<User> {
    return this.orm.save(user);
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.orm.update({ id: userId }, { passwordHash });
  }

  /**
   * Forgot-password write: ONE conditional UPDATE (status must still be ACTIVE when the row is written), so a reset that races a
   * discard / delete of the row, or that arrives with a code meant for another account, can never change a password. False = nothing written.
   */
  async updatePasswordHashIfActive(userId: string, passwordHash: string): Promise<boolean> {
    const res = await this.orm.update({ id: userId, status: UserStatus.ACTIVE }, { passwordHash });
    return (res.affected ?? 0) > 0;
  }

  async updateEmail(userId: string, email: string): Promise<void> {
    await this.orm.update({ id: userId }, { email: email.toLowerCase() });
  }

  async updateProfile(
    userId: string,
    data: { fullName?: string; avatarUrl?: string },
  ): Promise<void> {
    await this.orm.update({ id: userId }, data);
  }

  /**
   * Admin lock / unlock. NEVER touches an account that is waiting for its e-mail holder (PENDING_ACTIVATION, C4): a LOCKED copy
   * would be skipped by the expiry sweep and block the e-mail for ever, an ACTIVE one would be activated without the holder.
   * Returns false when nothing changed (unknown id, or the account is PENDING_ACTIVATION).
   */
  async updateStatus(userId: string, status: UserStatus): Promise<boolean> {
    return this.orm.manager.transaction(async (m) => {
      const res = await m
        .getRepository(User)
        .createQueryBuilder()
        .update(User)
        .set({ status })
        .where('id = :userId AND status <> :pending', { userId, pending: UserStatus.PENDING_ACTIVATION })
        .execute();
      if ((res.affected ?? 0) === 0) return false;
      // C4: a suspended owner's open invite links die with the suspension (same transaction as the status change)
      if (status !== UserStatus.ACTIVE) await revokePendingInvites(m, userId);
      return true;
    });
  }

  /**
   * Soft-delete (anonymised email, status DELETED), the single writer of that status for ordinary deletes. One
   * transaction under the row lock (C4):
   *  - an account that still owns live sub-accounts is refused (SubAccountHasChildrenException, D-C4-4);
   *  - the transition is conditional on the account not being deleted already, so it cannot run twice;
   *  - a sub-account gives its slot back to the owner: `sub_account_count - 1` in the SAME transaction.
   * Returns the deleted account's owner (null for a normal account), or null when there is nothing to delete.
   */
  async softDelete(
    userId: string,
    anonymizedEmail: string,
  ): Promise<{ parentAccountId: string | null } | null> {
    return this.orm.manager.transaction(async (m) => {
      const rows: Array<{
        status: UserStatus;
        sub_account_count: number;
        parent_account_id: string | null;
      }> = await m.query(
        `SELECT status, sub_account_count, parent_account_id FROM users WHERE id = $1 FOR NO KEY UPDATE`,
        [userId],
      );
      const row = rows[0];
      if (!row || row.status === UserStatus.DELETED) return null;
      if (row.sub_account_count > 0) {
        throw new SubAccountHasChildrenException({
          subAccountCount: row.sub_account_count,
        });
      }
      await assertWalletSettled(m, userId);
      await m.query(
        `UPDATE users SET email = $2, status = $3 WHERE id = $1 AND status <> $3`,
        [userId, anonymizedEmail, UserStatus.DELETED],
      );
      if (row.parent_account_id) {
        await releaseSubAccountSlot(m, row.parent_account_id);
      }
      await revokePendingInvites(m, userId);
      return { parentAccountId: row.parent_account_id };
    });
  }

  async findActiveByRole(role: UserRole): Promise<User[]> {
    return this.orm
      .createQueryBuilder('user')
      .where(`:role = ANY(string_to_array(user.roles, ','))`, { role })
      .andWhere('user.status = :status', { status: UserStatus.ACTIVE })
      .getMany();
  }

  async findActiveByShopAndRole(
    shopId: string,
    role: UserRole,
  ): Promise<User[]> {
    return this.orm
      .createQueryBuilder('user')
      .where(`:role = ANY(string_to_array(user.roles, ','))`, { role })
      .andWhere('user.status = :status', { status: UserStatus.ACTIVE })
      .andWhere('user.shopId = :shopId', { shopId })
      .getMany();
  }

  async countActive(): Promise<number> {
    return this.orm.count({ where: { status: UserStatus.ACTIVE } });
  }

  async countActiveByRoles(roles: UserRole[]): Promise<number> {
    if (roles.length === 0) return 0;
    const qb = this.orm
      .createQueryBuilder('user')
      .where('user.status = :status', { status: UserStatus.ACTIVE });
    const parts = roles.map(
      (_r, i) => `:role${i} = ANY(string_to_array(user.roles, ','))`,
    );
    qb.andWhere(`(${parts.join(' OR ')})`);
    roles.forEach((role, i) => qb.setParameter(`role${i}`, role));
    return qb.getCount();
  }

  async countActiveByIds(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;
    return this.orm.count({
      where: { id: In(ids), status: UserStatus.ACTIVE },
    });
  }

  async listCustomers(
    filter: ListUsersFilter,
  ): Promise<PaginatedResult<User>> {
    const qb = this.orm
      .createQueryBuilder('user')
      .where('user.status != :deleted', { deleted: UserStatus.DELETED });

    // Exclude platform staff (ADMIN, SUPER_ADMIN) — managed via staff pages
    if (!filter.includeStaff) qb.andWhere("user.roles NOT LIKE '%ADMIN%'");

    if (filter.status) {
      qb.andWhere('user.status = :status', { status: filter.status });
    }

    if (filter.q) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      qb.andWhere(
        // the exact id too: a screen holding an id reads that account back
        '(LOWER(user.email) LIKE :q OR LOWER(user.full_name) LIKE :q OR CAST(user.id AS text) = :exact)',
        { q: like, exact: filter.q.trim().toLowerCase() },
      );
    }

    const { skip, take } = getSkipTake(filter);

    qb.orderBy('user.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async listStaff(filter: {
    shopId?: string;
    role?: UserRole;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<User>> {
    /**
     * Pool for admin staff management:
     * - Shop staff: WAREHOUSE / CS / ACCOUNTANT
     * - Candidates: BUYER without SELLER (not yet assigned to a shop role)
     * Excludes SELLER / ADMIN / SUPER_ADMIN accounts.
     */
    const rolesCol = `string_to_array(user.roles, ',')`;
    const qb = this.orm
      .createQueryBuilder('user')
      .where('user.status != :deleted', { deleted: UserStatus.DELETED })
      .andWhere(
        `(
          :warehouse = ANY(${rolesCol})
          OR :cs = ANY(${rolesCol})
          OR :accountant = ANY(${rolesCol})
          OR (
            :buyer = ANY(${rolesCol})
            AND NOT (:seller = ANY(${rolesCol}))
            AND NOT (:admin = ANY(${rolesCol}))
            AND NOT (:superAdmin = ANY(${rolesCol}))
          )
        )`,
        {
          warehouse: UserRole.WAREHOUSE,
          cs: UserRole.CS,
          accountant: UserRole.ACCOUNTANT,
          buyer: UserRole.BUYER,
          seller: UserRole.SELLER,
          admin: UserRole.ADMIN,
          superAdmin: UserRole.SUPER_ADMIN,
        },
      )
      // Anyone with SELLER is a shop owner — never in this list
      .andWhere(`NOT (:seller = ANY(${rolesCol}))`, {
        seller: UserRole.SELLER,
      });

    if (filter.shopId) {
      // Staff of this shop, or unassigned buyers (candidates)
      qb.andWhere(
        `(
          user.shopId = :shopId
          OR (
            user.shopId IS NULL
            AND :buyer = ANY(${rolesCol})
            AND NOT (:seller = ANY(${rolesCol}))
          )
        )`,
        {
          shopId: filter.shopId,
          buyer: UserRole.BUYER,
          seller: UserRole.SELLER,
        },
      );
    }

    if (filter.role) {
      qb.andWhere(`:role = ANY(${rolesCol})`, { role: filter.role });
      if (filter.role === UserRole.BUYER) {
        qb.andWhere(`NOT (:seller = ANY(${rolesCol}))`, {
          seller: UserRole.SELLER,
        });
      }
    }

    if (filter.q) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(user.email) LIKE :q OR LOWER(user.full_name) LIKE :q)',
        { q: like },
      );
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('user.createdAt', 'DESC').skip(skip).take(take);

    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async listPlatformStaff(filter: {
    status?: UserStatus;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<PaginatedResult<User>> {
    const rolesCol = `string_to_array(user.roles, ',')`;
    const pendingCol = `string_to_array(COALESCE(user.pending_roles, ''), ',')`;
    const qb = this.orm
      .createQueryBuilder('user')
      .where('user.status != :deleted', { deleted: UserStatus.DELETED })
      .andWhere('user.shop_id IS NULL')
      .andWhere(
        `(
          :admin = ANY(${rolesCol})
          OR :admin = ANY(${pendingCol})
        )`,
        { admin: UserRole.ADMIN },
      )
      .andWhere(`NOT (:superAdmin = ANY(${rolesCol}))`, {
        superAdmin: UserRole.SUPER_ADMIN,
      });

    if (filter.status) {
      qb.andWhere('user.status = :status', { status: filter.status });
    }

    if (filter.q) {
      const like = `%${filter.q.trim().toLowerCase()}%`;
      qb.andWhere(
        '(LOWER(user.email) LIKE :q OR LOWER(user.full_name) LIKE :q)',
        { q: like },
      );
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('user.createdAt', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  async findActiveForRankReconcile(limit: number): Promise<User[]> {
    return this.orm.find({
      where: { status: UserStatus.ACTIVE },
      order: { mlmRank: 'ASC' },
      take: limit,
    });
  }
}
