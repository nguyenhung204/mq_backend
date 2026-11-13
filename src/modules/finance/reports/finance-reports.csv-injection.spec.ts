import * as ExcelJS from 'exceljs';
import { neutraliseFormulaCell } from '../shared/spreadsheet-safe';
import { FinanceReportsService } from './finance-reports.service';

type Priv = {
  toCsv(rows: unknown[]): string;
  toXlsxBuffer(rows: unknown[]): Promise<Buffer>;
};

const row = (over: Record<string, unknown>) => ({
  type: 'ORDER',
  id: 'o1',
  shopId: 's1',
  shopName: 'Shop',
  shopOwnerName: 'Owner',
  buyerId: 'b1',
  buyerName: 'Buyer',
  amount: '-12.50',
  currency: 'TWD',
  status: 'PAID',
  occurredAt: '2026-11-01',
  ref: null,
  ...over,
});

describe('finance export formula injection (N7)', () => {
  const svc = Object.create(FinanceReportsService.prototype) as Priv;

  it.each(['=HYPERLINK("http://evil","x")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\rcmd', ' =1+1'])(
    'neutralises %j',
    (v) => {
      expect(neutraliseFormulaCell(v)).toBe(`'${v}`);
    },
  );

  it('leaves normal text and plain numbers alone', () => {
    expect(neutraliseFormulaCell('Nguyen Van A')).toBe('Nguyen Van A');
    expect(neutraliseFormulaCell('-12.50')).toBe('-12.50');
    expect(neutraliseFormulaCell('1000')).toBe('1000');
    expect(neutraliseFormulaCell('')).toBe('');
  });

  it('CSV: attacker-controlled names are prefixed, negative amounts are not', () => {
    const csv = svc.toCsv([row({ shopName: '=cmd|"/c calc"!A1', buyerName: '@evil' })]);
    expect(csv).toContain('"\'=cmd|""/c calc""!A1"');
    expect(csv).toContain('"\'@evil"');
    expect(csv).toContain('"-12.50"');
  });

  it('XLSX: formula-looking cells are stored as text with the apostrophe', async () => {
    const buf = await svc.toXlsxBuffer([row({ shopName: '=1+1' })]);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const cells = wb.getWorksheet('Transactions')!.getRow(2).values as unknown[];
    expect(cells).toContain("'=1+1");
    expect(cells).not.toContain('=1+1');
  });
});
