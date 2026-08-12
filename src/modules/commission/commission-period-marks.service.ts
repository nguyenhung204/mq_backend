import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CommissionPeriodMark } from './entities/commission-period-mark.entity';

@Injectable()
export class CommissionPeriodMarksService {
  constructor(
    @InjectRepository(CommissionPeriodMark)
    private readonly marks: Repository<CommissionPeriodMark>,
    private readonly audit: AuditLogger,
  ) {}

  async list(filter: { yearMonth?: string }) {
    const qb = this.marks.createQueryBuilder('m');
    if (filter.yearMonth?.trim()) {
      qb.andWhere('m.yearMonth = :yearMonth', {
        yearMonth: filter.yearMonth.trim(),
      });
    }
    const rows = await qb
      .orderBy('m.yearMonth', 'DESC')
      .addOrderBy('m.markedAt', 'DESC')
      .getMany();
    return {
      message: 'Commission period marks retrieved',
      data: rows.map(toCommissionPeriodMarkView),
    };
  }

  async markPaid(actor: AuthUser, yearMonth: string, note?: string) {
    const ym = yearMonth.trim();
    let row = await this.marks.findOne({ where: { yearMonth: ym } });
    if (!row) {
      row = this.marks.create({
        yearMonth: ym,
        markedAt: new Date(),
        markedBy: actor.id,
        note: note?.trim() || null,
      });
    } else {
      row.markedAt = new Date();
      row.markedBy = actor.id;
      row.note = note?.trim() || row.note;
    }
    const saved = await this.marks.save(row);

    this.audit.info({
      action: 'admin.commission.period.mark_paid',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'commission_period_mark',
      resourceId: saved.yearMonth,
      meta: { note: saved.note },
    });

    return {
      message: 'Commission period marked paid',
      data: toCommissionPeriodMarkView(saved),
    };
  }
}

function toCommissionPeriodMarkView(row: CommissionPeriodMark) {
  return {
    yearMonth: row.yearMonth,
    markedAt: row.markedAt.toISOString(),
    markedBy: row.markedBy,
    note: row.note,
  };
}
