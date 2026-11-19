import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  DisputeRefundDto,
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
});
