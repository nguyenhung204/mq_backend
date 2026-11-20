import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Readable } from 'stream';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { RefundCaseFilterDto } from '../orders/refund-cases/dto/refund-case.dto';
import { CommissionExportDto, WalletExportDto } from './accounting-export.dto';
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
    open: jest
      .fn()
      .mockImplementation(() =>
        Promise.resolve({
          filename: 'x_2026-11-20.csv',
          chunks: chunks(),
          dispose: jest.fn(),
        }),
      ),
    summary: jest.fn().mockResolvedValue({ rowCount: 2 }),
  };
  const ctrl = new AccountingExportController(exports as never);

  it('streams a UTF-8 CSV attachment with no-store caching', async () => {
    const res = { set: jest.fn() };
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
    const res = { set: jest.fn() };
    await ctrl.refundCases(
      user,
      { from: '2026-11-01', to: '2026-11-30' } as RefundCaseFilterDto,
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
