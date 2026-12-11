import { BadRequestException, Injectable } from '@nestjs/common';
import {
  DisplayCurrency,
  FX_BASE_CURRENCY,
  FX_QUOTE_CURRENCIES,
  SUPPORTED_DISPLAY_CURRENCIES,
} from '../../common/constants/currency.constants';
import { FxRateChangedException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UpdateFxRatesDto } from './dto/update-fx-rates.dto';
import { FxRateRepository } from './fx-rate.repository';
import { truncWholeProduct } from '../commission/money-alloc';

export type FxRatesMap = Record<string, number>;

export type FxRatesView = {
  base: string;
  asOf: string;
  source: string;
  rates: FxRatesMap;
  updatedBy: string | null;
};

@Injectable()
export class FxService {
  constructor(
    private readonly fxRepo: FxRateRepository,
    private readonly audit: AuditLogger,
  ) {}

  async getLatestRates(base = FX_BASE_CURRENCY): Promise<FxRatesView> {
    const rows = await this.fxRepo.findLatestByBase(base);
    const rates: FxRatesMap = { TWD: 1 };
    let asOf = new Date(0);
    let source = 'seed';
    let updatedBy: string | null = null;

    for (const row of rows) {
      rates[row.quoteCurrency] = Number(row.rate);
      if (row.effectiveAt > asOf) {
        asOf = row.effectiveAt;
        source = row.source;
        updatedBy = row.createdBy;
      }
    }

    for (const quote of FX_QUOTE_CURRENCIES) {
      if (rates[quote] == null) {
        throw new BadRequestException(`Missing FX rate for ${quote}`);
      }
    }

    return {
      base,
      asOf: asOf.toISOString(),
      source,
      rates,
      updatedBy,
    };
  }

  async getHistory(limit = 20) {
    const rows = await this.fxRepo.findHistory(FX_BASE_CURRENCY, limit);
    return rows.map((r) => ({
      id: r.id,
      quoteCurrency: r.quoteCurrency,
      rate: Number(r.rate),
      effectiveAt: r.effectiveAt.toISOString(),
      source: r.source,
      createdBy: r.createdBy,
      note: r.note,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async updateRates(actor: AuthUser, dto: UpdateFxRatesDto): Promise<FxRatesView> {
    const before = await this.getLatestRates();
    const effectiveAt = new Date();
    const rows = FX_QUOTE_CURRENCIES.map((quote) => ({
      quoteCurrency: quote,
      rate: String(dto.rates[quote]),
      effectiveAt,
      source: 'manual' as const,
      createdBy: actor.id,
      note: dto.note ?? null,
    }));

    await this.fxRepo.insertMany(rows);
    const after = await this.getLatestRates();

    this.audit.info({
      action: 'fx.rates.update',
      outcome: 'success',
      actorId: actor.id,
      actorEmail: actor.email,
      resourceType: 'fx_rates',
      meta: { note: dto.note ?? null },
      before: { rates: before.rates, asOf: before.asOf },
      after: { rates: after.rates, asOf: after.asOf },
    });

    return after;
  }

  /**
   * Rates as of an instant: latest row per quote with effectiveAt <= asOf.
   * Missing quotes fall through to latest overall (still returned).
   */
  async resolveRatesAsOf(
    asOf: Date,
    base = FX_BASE_CURRENCY,
  ): Promise<FxRatesView> {
    const rows = await this.fxRepo.findAsOf(asOf, base);
    if (rows.length === 0) {
      return this.getLatestRates(base);
    }

    const rates: FxRatesMap = { TWD: 1 };
    let latestAt = new Date(0);
    let source = 'seed';
    let updatedBy: string | null = null;

    for (const row of rows) {
      rates[row.quoteCurrency] = Number(row.rate);
      if (row.effectiveAt > latestAt) {
        latestAt = row.effectiveAt;
        source = row.source;
        updatedBy = row.createdBy;
      }
    }

    const missing = FX_QUOTE_CURRENCIES.filter((q) => rates[q] == null);
    if (missing.length > 0) {
      const latest = await this.getLatestRates(base);
      for (const q of missing) {
        if (latest.rates[q] != null) rates[q] = latest.rates[q];
      }
      if (latestAt.getTime() === 0) {
        latestAt = new Date(latest.asOf);
        source = latest.source;
        updatedBy = latest.updatedBy;
      }
    }

    return {
      base,
      asOf: (latestAt.getTime() === 0 ? asOf : latestAt).toISOString(),
      source,
      rates,
      updatedBy,
    };
  }

  isSupportedDisplayCurrency(currency: string): currency is DisplayCurrency {
    return (SUPPORTED_DISPLAY_CURRENCIES as readonly string[]).includes(currency);
  }

  convertFromTwd(amountTwd: number, displayCurrency: string, rates?: FxRatesMap): number {
    const map = rates ?? undefined;
    const currency = this.isSupportedDisplayCurrency(displayCurrency)
      ? displayCurrency
      : FX_BASE_CURRENCY;
    if (currency === FX_BASE_CURRENCY) return amountTwd;

    const rate = map
      ? map[currency]
      : undefined;
    if (rate == null) return amountTwd;
    return amountTwd * rate;
  }

  async resolveSnapshot(
    displayCurrency?: string | null,
    totalTwd?: string,
    clientFxAsOf?: string | null,
  ) {
    const currency =
      displayCurrency && this.isSupportedDisplayCurrency(displayCurrency)
        ? displayCurrency
        : FX_BASE_CURRENCY;
    const latest = await this.getLatestRates();

    if (currency !== FX_BASE_CURRENCY) {
      if (!clientFxAsOf || clientFxAsOf.trim().length === 0) {
        throw new BadRequestException(
          'fxAsOf is required when displayCurrency is not TWD',
        );
      }
    }

    if (
      currency !== FX_BASE_CURRENCY &&
      clientFxAsOf &&
      clientFxAsOf.trim().length > 0
    ) {
      const clientMs = Date.parse(clientFxAsOf);
      const latestMs = Date.parse(latest.asOf);
      // a value that is not a time must not skip the "rate changed" check below
      if (!Number.isFinite(clientMs)) {
        throw new BadRequestException('fxAsOf must be an ISO date-time');
      }
      if (Number.isFinite(latestMs) && clientMs !== latestMs) {
        throw new FxRateChangedException({
          asOf: latest.asOf,
          rates: latest.rates,
          displayCurrency: currency,
        });
      }
    }

    const rate = currency === FX_BASE_CURRENCY ? 1 : latest.rates[currency] ?? 1;
    const totalNum = totalTwd != null ? Number(totalTwd) : 0;
    const displayTotal =
      currency === FX_BASE_CURRENCY
        ? totalNum
        : truncWholeProduct(totalNum, rate); // MQ-07: regional amounts are whole, cut

    return {
      displayCurrency: currency,
      fxRate: String(rate),
      fxAsOf: new Date(latest.asOf),
      displayTotal: String(displayTotal),
    };
  }
}
