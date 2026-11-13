import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Permission, PermissionScope } from '../../../common/constants/permissions';
import {
  ForbiddenActionException,
  ShopNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { resolvePermissionScope } from '../../../common/rbac/role-permission.matrix';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ShopsRepository } from '../../shops/shops.repository';
import { PlatformFeePeriodMark } from '../entities/platform-fee-period-mark.entity';

@Injectable()
export class PlatformFeePeriodMarksService {
  constructor(
    @InjectRepository(PlatformFeePeriodMark)
    private readonly marks: Repository<PlatformFeePeriodMark>,
    private readonly shopsRepo: ShopsRepository,
    private readonly audit: AuditLogger,
  ) {}

  async list(
    actor: AuthUser,
    filter: { shopId?: string; yearMonth?: string },
  ) {
    // A1: a SHOP-scoped caller (SELLER) only ever reads its own shop's marks.
    const scope = resolvePermissionScope(actor.roles, Permission.PAYOUT_SELLER);
    if (scope === PermissionScope.SHOP) {
      const own = await this.shopsRepo.findByOwnerId(actor.id);
      if (!own) throw new ForbiddenActionException();
      if (filter.shopId && filter.shopId !== own.id) {
        throw new ShopNotFoundException();
      }
      filter = { ...filter, shopId: own.id };
    } else if (scope !== PermissionScope.ALL && scope !== PermissionScope.APPROVE) {
      throw new ForbiddenActionException();
    }
    const qb = this.marks.createQueryBuilder('m');
    if (filter.shopId) {
      qb.andWhere('m.shopId = :shopId', { shopId: filter.shopId });
    }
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
      message: 'Platform fee period marks retrieved',
      data: rows.map(toPlatformFeePeriodMarkView),
    };
  }

  async markCollected(
    actor: AuthUser,
    shopId: string,
    yearMonth: string,
    note?: string,
  ) {
    const shop = await this.shopsRepo.findById(shopId);
    if (!shop) throw new ShopNotFoundException();

    const ym = yearMonth.trim();
    let row = await this.marks.findOne({
      where: { shopId, yearMonth: ym },
    });
    if (!row) {
      row = this.marks.create({
        shopId,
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
      action: 'admin.finance.fee_period.mark_collected',
      outcome: 'success',
      actorId: actor.id,
      resourceType: 'platform_fee_period_mark',
      resourceId: saved.id,
      meta: { shopId, yearMonth: ym, note: saved.note },
    });

    return {
      message: 'Platform fee period marked collected',
      data: toPlatformFeePeriodMarkView(saved),
    };
  }
}

function toPlatformFeePeriodMarkView(row: PlatformFeePeriodMark) {
  return {
    id: row.id,
    shopId: row.shopId,
    yearMonth: row.yearMonth,
    markedAt: row.markedAt.toISOString(),
    markedBy: row.markedBy,
    note: row.note,
  };
}
