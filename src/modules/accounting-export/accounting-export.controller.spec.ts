import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EventEmitter } from 'events';
import { Readable } from 'stream';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { RefundCaseFilterDto } from '../orders/refund-cases/dto/refund-case.dto';
import { RegionInvalidException } from '../../common/errors/domain.exceptions';
import {
  CommissionExportDto,
  RefundCaseExportFilterDto,
  WalletExportDto,
} from './accounting-export.dto';
import { AccountingExportController } from './accounting-export.controller';
import { CSV_BOM } from './csv';

async function read(stream: Readable): Promise<string> {
  let out = '';
  for await (const c of stream) out += (c as Buffer | string).toString();
  return out;
}

describe('AccountingExportController', () => {
  const user = { id: 'u1' } as AuthUser;
  const chunks = async function* () {
    yield `${CSV_BOM}a,b\r\n`;
    yield '1,2\r\n';
  };
  const exports = {
    refundCasesPlan: jest.fn().mockResolvedValue({ kind: 'refund_cases' }),
    commissionLedgerPlan: jest
      .fn()
      .mockReturnValue({ kind: 'commission_ledger' }),
    walletTransactionsPlan: jest
      .fn()
      .mockReturnValue({ kind: 'wallet_transactions' }),
    open: jest.fn().mockImplementation(() =>
      Promise.resolve({
        filename: 'x_2026-11-20.csv',
        chunks: chunks(),
        dispose: jest.fn(),
      }),
    ),
    summary: jest.fn().mockResolvedValue({ rowCount: 2 }),
  };
  const regions = {
    assertKnown: jest.fn(async (c: string) => {
      if (!['TW', 'VN', 'MY', 'SG'].includes(c)) throw new RegionInvalidException(c);
      return { code: c };
    }),
  };
  const ctrl = new AccountingExportController(exports as never, regions as never, { resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) } as never);

  it('streams a UTF-8 CSV attachment with no-store caching', async () => {
    const res = { set: jest.fn(), once: jest.fn() };
    const file = await ctrl.commission(
      user,
      { from: '2026-10-01', to: '2026-10-31' } as CommissionExportDto,
      res as never,
    );
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="x_2026-11-20.csv"',
        'Cache-Control': 'no-store',
      }),
    );
    const body = await read(file.getStream());
    expect(body.startsWith(CSV_BOM)).toBe(true);
    expect(body.endsWith('\r\n')).toBe(true);
    expect(exports.open).toHaveBeenCalledWith(
      { kind: 'commission_ledger' },
      user,
    );
  });

  it('refund-case and wallet exports and the summaries delegate to the same plans', async () => {
    const res = { set: jest.fn(), once: jest.fn() };
    await ctrl.refundCases(
      user,
      { from: '2026-11-01', to: '2026-11-30' } as RefundCaseExportFilterDto,
      res as never,
    );
    await ctrl.wallet(
      user,
      { from: '2026-09-01', to: '2026-09-30' } as WalletExportDto,
      res as never,
    );
    expect(exports.refundCasesPlan).toHaveBeenCalled();
    expect(exports.walletTransactionsPlan).toHaveBeenCalled();
    expect(
      await ctrl.walletSummary({
        from: '2026-09-01',
        to: '2026-09-30',
      } as WalletExportDto),
    ).toEqual({ message: 'OK', data: { rowCount: 2 } });
  });
});

describe('region filter of the exports (C3a)', () => {
  const user = { id: 'u1' } as AuthUser;
  const make = () => {
    const exports = {
      refundCasesPlan: jest.fn().mockResolvedValue({}),
      commissionLedgerPlan: jest.fn().mockReturnValue({}),
      walletTransactionsPlan: jest.fn().mockReturnValue({}),
      open: jest.fn().mockResolvedValue({ filename: 'f.csv', chunks: (async function* () { yield 'x'; })(), dispose: jest.fn() }),
      summary: jest.fn().mockResolvedValue({}),
    };
    const regions = {
      assertKnown: jest.fn(async (c: string) => {
        if (!['TW', 'VN', 'MY', 'SG'].includes(c)) throw new RegionInvalidException(c);
        return { code: c };
      }),
    };
    return { exports, regions, ctrl: new AccountingExportController(exports as never, regions as never, { resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) } as never) };
  };
  const range = { from: '2026-10-01', to: '2026-10-31' };

  it('every export and summary route refuses an unknown region (400 REGION_INVALID) before opening anything', async () => {
    const { ctrl, exports } = make();
    const res = { set: jest.fn(), once: jest.fn() } as never;
    const calls: Array<() => Promise<unknown>> = [
      () => ctrl.refundCases(user, { ...range, region: 'US' } as RefundCaseExportFilterDto, res),
      () => ctrl.refundCasesSummary(user, { ...range, region: 'US' } as RefundCaseExportFilterDto),
      () => ctrl.commission(user, { ...range, region: 'US' } as CommissionExportDto, res),
      () => ctrl.commissionSummary({ ...range, region: 'US' } as CommissionExportDto),
      () => ctrl.wallet(user, { ...range, region: 'US' } as WalletExportDto, res),
      () => ctrl.walletSummary({ ...range, region: 'US' } as WalletExportDto),
    ];
    for (const c of calls) await expect(c()).rejects.toBeInstanceOf(RegionInvalidException);
    expect(exports.open).not.toHaveBeenCalled();
    expect(exports.summary).not.toHaveBeenCalled();
  });

  it('a known region passes through to the plan; no region means no check', async () => {
    const { ctrl, exports, regions } = make();
    await ctrl.commissionSummary({ ...range, region: 'VN' } as CommissionExportDto);
    expect(exports.commissionLedgerPlan).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ region: 'VN' }));
    await ctrl.walletSummary({ ...range } as WalletExportDto);
    expect(regions.assertKnown).toHaveBeenCalledTimes(1);
  });

  it('the DTOs upper-case the region and refuse anything that is not 2-8 letters; the tracking list DTO has no region', async () => {
    const dto = plainToInstance(CommissionExportDto, { ...range, region: ' vn ' });
    expect(dto.region).toBe('VN');
    expect(await validate(dto)).toEqual([]);
    for (const bad of ['V', 'V1', 'TOOLONGCODE', "TW'; --"]) {
      expect((await validate(plainToInstance(WalletExportDto, { ...range, region: bad }))).length).toBeGreaterThan(0);
      expect((await validate(plainToInstance(RefundCaseExportFilterDto, { region: bad }))).length).toBeGreaterThan(0);
    }
    // the global ValidationPipe forbids unknown fields: the tracking list / summary refuse `region`
    expect(
      (await validate(plainToInstance(RefundCaseFilterDto, { region: 'VN' }), { whitelist: true, forbidNonWhitelisted: true })).length,
    ).toBeGreaterThan(0);
  });
});

describe('export / tracking query DTOs', () => {
  const bad = async (cls: new () => object, o: Record<string, unknown>) =>
    (await validate(plainToInstance(cls, o))).length > 0;
  it('require real-looking dates, uuids and enums', async () => {
    expect(await bad(CommissionExportDto, { to: '2026-10-31' })).toBe(true); // from missing
    expect(
      await bad(CommissionExportDto, { from: '10/01/2026', to: '2026-10-31' }),
    ).toBe(true);
    expect(
      await bad(CommissionExportDto, {
        from: '2026-10-01',
        to: '2026-10-31',
        type: 'NOPE',
      }),
    ).toBe(true);
    expect(
      await bad(CommissionExportDto, {
        from: '2026-10-01',
        to: '2026-10-31',
        beneficiaryId: 'x',
      }),
    ).toBe(true);
    expect(
      await bad(WalletExportDto, {
        from: '2026-10-01',
        to: '2026-10-31',
        reason: 'NOPE',
      }),
    ).toBe(true);
    expect(
      await bad(CommissionExportDto, {
        from: '2026-10-01',
        to: '2026-10-31',
        type: 'TEAM',
      }),
    ).toBe(false);
    expect(await bad(RefundCaseFilterDto, { minAmount: '1.234' })).toBe(true);
    expect(await bad(RefundCaseFilterDto, { overdue: 'maybe' })).toBe(true);
    expect(await bad(RefundCaseFilterDto, { kind: 'half' })).toBe(true);
    expect(await bad(RefundCaseFilterDto, { shopId: 'nope' })).toBe(true);
    expect(
      await bad(RefundCaseFilterDto, {
        minAmount: '100.5',
        overdue: 'true',
        kind: 'partial',
      }),
    ).toBe(false);
  });
});

describe('AccountingExportController lease (C2 fix)', () => {
  it('the export lease is freed when the RESPONSE closes or errors, even if the stream was never consumed', async () => {
    for (const ev of ['close', 'error']) {
      const dispose = jest.fn();
      const exports = {
        commissionLedgerPlan: jest.fn().mockReturnValue({ kind: 'commission_ledger' }),
        open: jest.fn().mockResolvedValue({
          filename: 'x.csv',
          chunks: (async function* () {
            yield 'a\r\n';
          })(),
          dispose,
        }),
      };
      const ctrl = new AccountingExportController(exports as never, { assertKnown: jest.fn() } as never, { resolveStaffBoundShopId: jest.fn().mockResolvedValue(null) } as never);
      const res = new EventEmitter() as EventEmitter & { set: jest.Mock };
      res.set = jest.fn();
      await ctrl.commission({ id: 'u1' } as AuthUser, { from: '2026-10-01', to: '2026-10-31' } as CommissionExportDto, res as never);
      expect(dispose).not.toHaveBeenCalled();
      res.emit(ev);
      expect(dispose).toHaveBeenCalledTimes(1);
    }
  });
});
