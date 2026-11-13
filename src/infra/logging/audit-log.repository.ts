import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../common/pagination';
import { AuditLog, AuditLogLevel, AuditLogOutcome } from './audit-log.entity';

export interface InsertAuditLogData {
  level: AuditLogLevel;
  action: string;
  outcome: AuditLogOutcome;
  actorId?: string | null;
  actorEmail?: string | null;
  actorIp?: string | null;
  resourceType?: string | null;
  resourceId?: string | null;
  beforeJson?: Record<string, unknown> | null;
  afterJson?: Record<string, unknown> | null;
  reason?: string | null;
  meta?: Record<string, unknown> | null;
}

export interface AuditLogQueryFilter extends PaginationInput {
  action?: string;
  actorId?: string;
  actorEmail?: string;
  ip?: string;
  outcome?: AuditLogOutcome;
  resourceType?: string;
  from?: Date;
  to?: Date;
}

/**
 * Audit repository — no update/delete methods (cleanup is handled by AuditCleanupJob).
 */
@Injectable()
export class AuditLogRepository {
  constructor(
    @InjectRepository(AuditLog)
    private readonly orm: Repository<AuditLog>,
  ) {}

  async insert(data: InsertAuditLogData): Promise<AuditLog> {
    const row = this.orm.create({
      level: data.level,
      action: data.action,
      outcome: data.outcome,
      actorId: data.actorId ?? null,
      actorEmail: data.actorEmail ?? null,
      // varchar(64): never lose the row because of a long value
      actorIp: data.actorIp ? data.actorIp.slice(0, 64) : null,
      resourceType: data.resourceType ?? null,
      resourceId: data.resourceId ?? null,
      beforeJson: data.beforeJson ?? null,
      afterJson: data.afterJson ?? null,
      reason: data.reason ?? null,
      meta: data.meta ?? null,
    });
    return this.orm.save(row);
  }

  async query(filter: AuditLogQueryFilter): Promise<PaginatedResult<AuditLog>> {
    const to = filter.to ?? new Date();
    const from =
      filter.from ??
      new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);

    const qb = this.orm
      .createQueryBuilder('a')
      .where('a.ts >= :from', { from })
      .andWhere('a.ts <= :to', { to });

    if (filter.action) {
      qb.andWhere('a.action ILIKE :action', { action: `%${filter.action}%` });
    }
    if (filter.actorId) {
      qb.andWhere('a.actor_id = :actorId', { actorId: filter.actorId });
    }
    if (filter.actorEmail) {
      qb.andWhere('a.actor_email ILIKE :actorEmail', {
        actorEmail: `%${filter.actorEmail}%`,
      });
    }
    if (filter.ip) {
      qb.andWhere('a.actor_ip = :ip', { ip: filter.ip });
    }
    if (filter.outcome) {
      qb.andWhere('a.outcome = :outcome', { outcome: filter.outcome });
    }
    if (filter.resourceType) {
      qb.andWhere('a.resource_type = :resourceType', {
        resourceType: filter.resourceType,
      });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('a.ts', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return {
      items,
      total,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }
}
