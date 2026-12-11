import { BadRequestException } from '@nestjs/common';
import { FX_BASE_CURRENCY } from '../../common/constants/currency.constants';
import { FxRateChangedException } from '../../common/errors/domain.exceptions';
import { AuditLogger } from '../../infra/logging/audit-logger';
import { FxRateRepository } from './fx-rate.repository';
import { FxService } from './fx.service';

describe('FxService', () => {
  const effectiveAt = new Date('2026-08-12T10:00:00.000Z');

  const fxRepo = {
    findLatestByBase: jest.fn(),
    findHistory: jest.fn(),
    insertMany: jest.fn(),
  };

  const audit = {
    info: jest.fn(),
    error: jest.fn(),
  };

  const service = new FxService(
    fxRepo as unknown as FxRateRepository,
    audit as unknown as AuditLogger,
  );

  const latestRows = [
    {
      quoteCurrency: 'MYR',
      rate: '0.1269',
      effectiveAt,
      source: 'seed',
      createdBy: null,
    },
    {
      quoteCurrency: 'SGD',
      rate: '0.0398',
      effectiveAt,
      source: 'seed',
      createdBy: null,
    },
    {
      quoteCurrency: 'USD',
      rate: '0.031',
      effectiveAt,
      source: 'seed',
      createdBy: null,
    },
    {
      quoteCurrency: 'VND',
      rate: '814.09',
      effectiveAt,
      source: 'seed',
      createdBy: null,
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    fxRepo.findLatestByBase.mockResolvedValue(latestRows);
  });

  it('getLatestRates returns map with TWD base and asOf', async () => {
    const view = await service.getLatestRates();
    expect(view.base).toBe(FX_BASE_CURRENCY);
    expect(view.rates.TWD).toBe(1);
    expect(view.rates.MYR).toBe(0.1269);
    expect(view.asOf).toBe(effectiveAt.toISOString());
  });

  it('getLatestRates throws when a quote is missing', async () => {
    fxRepo.findLatestByBase.mockResolvedValue(latestRows.slice(0, 2));
    await expect(service.getLatestRates()).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resolveSnapshot for TWD uses rate 1', async () => {
    const snap = await service.resolveSnapshot('TWD', '100');
    expect(snap.displayCurrency).toBe('TWD');
    expect(snap.fxRate).toBe('1');
    expect(snap.displayTotal).toBe('100');
  });

  it('resolveSnapshot for MYR with matching fxAsOf', async () => {
    const snap = await service.resolveSnapshot(
      'MYR',
      '100',
      effectiveAt.toISOString(),
    );
    expect(snap.displayCurrency).toBe('MYR');
    expect(snap.fxRate).toBe('0.1269');
    expect(snap.displayTotal).toBe('12');
  });

  it('resolveSnapshot for MYR rejects stale fxAsOf', async () => {
    await expect(
      service.resolveSnapshot('MYR', '100', '2026-01-01T00:00:00.000Z'),
    ).rejects.toBeInstanceOf(FxRateChangedException);
  });

  it.each(['abc', '2026-13-45T99:99:99Z', 'null'])('BUG-008: resolveSnapshot refuses an fxAsOf that is not a time (%s)', async (bad) => {
    await expect(service.resolveSnapshot('MYR', '100', bad)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('resolveSnapshot for MYR requires fxAsOf', async () => {
    await expect(service.resolveSnapshot('MYR', '100')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('updateRates inserts rows and audits', async () => {
    const newerAt = new Date('2026-08-12T11:00:00.000Z');
    fxRepo.insertMany.mockResolvedValue([]);
    fxRepo.findLatestByBase
      .mockResolvedValueOnce(latestRows)
      .mockResolvedValueOnce(
        latestRows.map((r) => ({ ...r, effectiveAt: newerAt })),
      );

    const actor = { id: 'admin-1', email: 'admin@test.com' } as never;
    const result = await service.updateRates(actor, {
      rates: { MYR: 0.13, VND: 800, SGD: 0.04, USD: 0.032 },
    });

    expect(fxRepo.insertMany).toHaveBeenCalled();
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'fx.rates.update' }),
    );
    expect(result.asOf).toBe(newerAt.toISOString());
  });
});
