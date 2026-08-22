import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { FinanceConfigStatus } from '../../../common/constants/finance-config-status';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { FinanceConfig } from '../entities/finance-config.entity';

export interface InsertFinanceConfigData {
  platformFeePercent: string;
  commissionPercent: string;
  pointUsdValue: string;
  gatewayName: string | null;
  apiKeyEnc: string | null;
  secretKeyEnc: string | null;
  createdByUserId: string;
}

export interface ListFinanceConfigsFilter extends PaginationInput {
  status?: FinanceConfigStatus;
}

@Injectable()
export class FinanceConfigRepository {
  constructor(
    @InjectRepository(FinanceConfig)
    private readonly orm: Repository<FinanceConfig>,
  ) {}

  async findById(id: string): Promise<FinanceConfig | null> {
    return this.orm.findOne({ where: { id } });
  }

  async findActive(): Promise<FinanceConfig | null> {
    return this.orm.findOne({
      where: { status: FinanceConfigStatus.ACTIVE },
      order: { activatedAt: 'DESC' },
    });
  }

  async insert(data: InsertFinanceConfigData): Promise<FinanceConfig> {
    const row = this.orm.create({
      ...data,
      status: FinanceConfigStatus.PENDING_APPROVAL,
      rejectionReason: null,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
    });
    return this.orm.save(row);
  }

  async save(row: FinanceConfig): Promise<FinanceConfig> {
    return this.orm.save(row);
  }

  async list(
    filter: ListFinanceConfigsFilter,
  ): Promise<PaginatedResult<FinanceConfig>> {
    const qb = this.orm.createQueryBuilder('cfg');
    if (filter.status) {
      qb.andWhere('cfg.status = :status', { status: filter.status });
    }
    const { skip, take } = getSkipTake(filter);
    qb.orderBy('cfg.createdAt', 'DESC').skip(skip).take(take);
    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  /** Demote previous ACTIVE rows when approving a new config. */
  async deactivateAllActive(): Promise<void> {
    await this.orm.update(
      { status: FinanceConfigStatus.ACTIVE },
      { status: FinanceConfigStatus.REJECTED },
    );
  }
}
