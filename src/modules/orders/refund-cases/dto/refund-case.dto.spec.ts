import 'reflect-metadata';
import { parseRefundCaseFilter } from '../refund-case-query';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  DisputeRefundDto,
  ListRefundCasesQueryDto,
  RefundCaseFilterDto,
  ListOwnRefundCasesQueryDto,
  MarkRefundPaidDto,
  OverrideRefundCaseDto,
} from './refund-case.dto';

const bad = async (cls: new () => object, o: Record<string, unknown>) =>
  (await validate(plainToInstance(cls, o))).length > 0;

describe('refund case DTOs', () => {
  it('dispute needs a note of at least 3 chars; whitespace does not count', async () => {
    expect(await bad(DisputeRefundDto, {})).toBe(true);
    expect(await bad(DisputeRefundDto, { note: '   ' })).toBe(true);
    expect(await bad(DisputeRefundDto, { note: 'ab' })).toBe(true);
    expect(await bad(DisputeRefundDto, { note: 'abc' })).toBe(false);
    expect(await bad(DisputeRefundDto, { note: 'x'.repeat(1001) })).toBe(true);
  });

  it('override needs a known status and a reason', async () => {
    expect(
      await bad(OverrideRefundCaseDto, { toStatus: 'WHATEVER', reason: 'abc' }),
    ).toBe(true);
    expect(
      await bad(OverrideRefundCaseDto, { toStatus: 'CLOSED', reason: ' a ' }),
    ).toBe(true);
    expect(await bad(OverrideRefundCaseDto, { toStatus: 'CLOSED' })).toBe(true);
    expect(
      await bad(OverrideRefundCaseDto, {
        toStatus: 'CLOSED',
        reason: 'settled',
      }),
    ).toBe(false);
  });

  it('mark-paid: optional text, reference capped at 120', async () => {
    expect(await bad(MarkRefundPaidDto, {})).toBe(false);
    expect(await bad(MarkRefundPaidDto, { reference: 'x'.repeat(121) })).toBe(
      true,
    );
    expect(await bad(MarkRefundPaidDto, { note: 123 })).toBe(true);
  });

  it('own list: known status only, page size capped', async () => {
    expect(await bad(ListOwnRefundCasesQueryDto, { status: 'NOPE' })).toBe(
      true,
    );
    expect(
      await bad(ListOwnRefundCasesQueryDto, {
        status: 'OPEN',
        pageSize: '101',
      }),
    ).toBe(true);
    expect(
      await bad(ListOwnRefundCasesQueryDto, {
        status: 'OPEN',
        pageSize: '100',
      }),
    ).toBe(false);
  });

  it('A6: a NUL byte in orderCode and a huge page number are 400s, on the list and on the summary filter', async () => {
    expect(await bad(ListRefundCasesQueryDto, { orderCode: 'A\u0000B' })).toBe(
      true,
    );
    expect(await bad(RefundCaseFilterDto, { orderCode: 'A\u0000B' })).toBe(
      true,
    );
    expect(await bad(ListRefundCasesQueryDto, { orderCode: 'ORD-1' })).toBe(
      false,
    );
    expect(
      await bad(ListRefundCasesQueryDto, { page: '99999999999999999999' }),
    ).toBe(true);
    expect(await bad(ListRefundCasesQueryDto, { page: '1000001' })).toBe(true);
    expect(await bad(ListRefundCasesQueryDto, { page: '1000000' })).toBe(false);
    expect(await bad(ListOwnRefundCasesQueryDto, { page: '1000001' })).toBe(
      true,
    );
  });

  it('L2: NUL is refused in every body string of the new DTOs', async () => {
    expect(await bad(MarkRefundPaidDto, { note: 'a\u0000' })).toBe(true);
    expect(await bad(MarkRefundPaidDto, { reference: 'a\u0000' })).toBe(true);
    expect(await bad(DisputeRefundDto, { note: 'abc\u0000' })).toBe(true);
    expect(
      await bad(OverrideRefundCaseDto, {
        toStatus: 'CLOSED',
        reason: 'abc\u0000',
      }),
    ).toBe(true);
  });

  it('L4: a one-sided date range gets the other end derived, so the 366-day rule holds', () => {
    const f = parseRefundCaseFilter({ from: '2026-01-01' });
    expect(f.to!.getTime() - f.from!.getTime()).toBe(366 * 86_400_000);
    const g = parseRefundCaseFilter({ to: '2026-06-30' });
    expect(g.to!.getTime() - g.from!.getTime()).toBe(366 * 86_400_000);
  });
});
