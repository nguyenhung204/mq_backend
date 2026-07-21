import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { User } from './entities/user.entity';

export interface InsertUserData {
  email: string;
  passwordHash: string;
  roles: UserRole[];
  fullName?: string | null;
  avatarUrl?: string | null;
  status?: UserStatus;
}

export interface ListUsersFilter extends PaginationInput {
  status?: UserStatus.ACTIVE | UserStatus.LOCKED;
}

@Injectable()
export class UsersRepository {
  constructor(
    @InjectRepository(User)
    private readonly orm: Repository<User>,
  ) {}

  async findById(id: string): Promise<User | null> {
    return this.orm.findOne({ where: { id } });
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

  async insert(data: InsertUserData): Promise<User> {
    const user = this.orm.create({
      email: data.email.toLowerCase(),
      passwordHash: data.passwordHash,
      fullName: data.fullName ?? null,
      avatarUrl: data.avatarUrl ?? null,
      status: data.status ?? UserStatus.ACTIVE,
      roles: data.roles,
    });
    return this.orm.save(user);
  }

  async save(user: User): Promise<User> {
    return this.orm.save(user);
  }

  async updatePasswordHash(userId: string, passwordHash: string): Promise<void> {
    await this.orm.update({ id: userId }, { passwordHash });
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

  async updateStatus(userId: string, status: UserStatus): Promise<void> {
    await this.orm.update({ id: userId }, { status });
  }

  async findActiveByRole(role: UserRole): Promise<User[]> {
    return this.orm
      .createQueryBuilder('user')
      .where(`:role = ANY(string_to_array(user.roles, ','))`, { role })
      .andWhere('user.status = :status', { status: UserStatus.ACTIVE })
      .getMany();
  }

  async listCustomers(
    filter: ListUsersFilter,
  ): Promise<PaginatedResult<User>> {
    const qb = this.orm
      .createQueryBuilder('user')
      .where('user.status != :deleted', { deleted: UserStatus.DELETED });

    if (filter.status) {
      qb.andWhere('user.status = :status', { status: filter.status });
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
}
