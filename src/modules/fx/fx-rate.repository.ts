import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, Repository } from 'typeorm';
import { FX_BASE_CURRENCY } from '../../common/constants/currency.constants';
import { FxRate } from './entities/fx-rate.entity';

export interface InsertFxRateRow {
  quoteCurrency: string;
  rate: string;
  effectiveAt: Date;
  source: FxRate['source'];
  createdBy?: string | null;
  note?: string | null;
}

@Injectable()
export class FxRateRepository {
  constructor(
    @InjectRepository(FxRate)
    private readonly orm: Repository<FxRate>,
  ) {}

  async findLatestByBase(baseCurrency = FX_BASE_CURRENCY): Promise<FxRate[]> {
    const rows = await this.orm.find({
      where: { baseCurrency },
      order: { effectiveAt: 'DESC', quoteCurrency: 'ASC' },
    });
    const seen = new Set<string>();
    const latest: FxRate[] = [];
    for (const row of rows) {
      if (seen.has(row.quoteCurrency)) continue;
      seen.add(row.quoteCurrency);
      latest.push(row);
    }
    return latest.sort((a, b) => a.quoteCurrency.localeCompare(b.quoteCurrency));
  }

  /** Latest rate per quote with effectiveAt <= asOf. */
  async findAsOf(
    asOf: Date,
    baseCurrency = FX_BASE_CURRENCY,
  ): Promise<FxRate[]> {
    const rows = await this.orm.find({
      where: { baseCurrency, effectiveAt: LessThanOrEqual(asOf) },
      order: { effectiveAt: 'DESC', quoteCurrency: 'ASC' },
    });
    const seen = new Set<string>();
    const latest: FxRate[] = [];
    for (const row of rows) {
      if (seen.has(row.quoteCurrency)) continue;
      seen.add(row.quoteCurrency);
      latest.push(row);
    }
    return latest.sort((a, b) => a.quoteCurrency.localeCompare(b.quoteCurrency));
  }

  async findHistory(
    baseCurrency = FX_BASE_CURRENCY,
    limit = 20,
  ): Promise<FxRate[]> {
    return this.orm.find({
      where: { baseCurrency },
      order: { effectiveAt: 'DESC', quoteCurrency: 'ASC' },
      take: limit,
    });
  }

  async insertMany(rows: InsertFxRateRow[]): Promise<FxRate[]> {
    const entities = rows.map((row) =>
      this.orm.create({
        baseCurrency: FX_BASE_CURRENCY,
        quoteCurrency: row.quoteCurrency,
        rate: row.rate,
        effectiveAt: row.effectiveAt,
        source: row.source,
        createdBy: row.createdBy ?? null,
        note: row.note ?? null,
      }),
    );
    return this.orm.save(entities);
  }
}
