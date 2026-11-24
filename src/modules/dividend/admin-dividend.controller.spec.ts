import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Permission } from '../../common/constants/permissions';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { PERMISSIONS_KEY } from '../../common/decorators/require-permissions.decorator';
import { AdminDividendController } from './admin-dividend.controller';
import { UpdateSettingDto } from '../settings/dto/update-setting.dto';
import { CreateDividendRateDto, SetDividendSlotsDto, TransferDividendSlotsDto } from './dto/dividend.dto';

const U1 = '00000000-0000-4000-8000-000000000001';
const U2 = '00000000-0000-4000-8000-000000000002';
const errs = async <T extends object>(cls: new () => T, plain: object) =>
  (await validate(plainToInstance(cls, plain))).map((e) => e.property).sort();

describe('AdminDividendController metadata and DTOs', () => {
  const proto = AdminDividendController.prototype as unknown as Record<string, () => void>;
  const meta = (key: string, name: string) => Reflect.getMetadata(key, proto[name]) as unknown;

  it('every write is idempotent-keyed: rates need CONFIG_MLM (SUPER_ADMIN), slots and transfers need MANAGE_DIVIDEND_SLOTS (ADMIN too); every read needs VIEW_MLM_COMSN', () => {
    for (const w of ['createRate', 'setSlots', 'transfer']) expect(meta(IDEMPOTENT_KEY, w)).toBe(true);
    expect(meta(PERMISSIONS_KEY, 'createRate')).toEqual([Permission.CONFIG_MLM]);
    for (const w of ['setSlots', 'transfer']) expect(meta(PERMISSIONS_KEY, w)).toEqual([Permission.MANAGE_DIVIDEND_SLOTS]);
    for (const r of ['listRates', 'listSlots', 'slotHistory', 'quarterReport']) {
      expect(meta(IDEMPOTENT_KEY, r)).toBeUndefined();
      expect(meta(PERMISSIONS_KEY, r)).toEqual([Permission.VIEW_MLM_COMSN]);
    }
  });

  it('rate DTO: percent 0..100 with at most 2 decimals, date shape, reason length', async () => {
    const ok = { ratePercent: 12.5, effectiveDate: '2026-12-01', reason: 'client' };
    expect(await errs(CreateDividendRateDto, ok)).toEqual([]);
    expect(await errs(CreateDividendRateDto, { ...ok, ratePercent: 12.345 })).toEqual(['ratePercent']);
    expect(await errs(CreateDividendRateDto, { ...ok, ratePercent: -1 })).toEqual(['ratePercent']);
    expect(await errs(CreateDividendRateDto, { ...ok, ratePercent: 100.01 })).toEqual(['ratePercent']);
    expect(await errs(CreateDividendRateDto, { ...ok, ratePercent: '12' })).toEqual(['ratePercent']);
    expect(await errs(CreateDividendRateDto, { ...ok, effectiveDate: '1/12/2026' })).toEqual(['effectiveDate']);
    expect(await errs(CreateDividendRateDto, { ...ok, reason: 'x' })).toEqual(['reason']);
    expect(await errs(CreateDividendRateDto, { ratePercent: 5 })).toEqual(['effectiveDate', 'reason']);
  });

  it('slot DTOs: integer slots, uuid users, quarter shape, ISO expiry', async () => {
    const ok = { userId: U1, slots: 3, reason: 'seed' };
    expect(await errs(SetDividendSlotsDto, ok)).toEqual([]);
    expect(await errs(SetDividendSlotsDto, { ...ok, slots: 1.5 })).toEqual(['slots']);
    expect(await errs(SetDividendSlotsDto, { ...ok, slots: -1 })).toEqual(['slots']);
    expect(await errs(SetDividendSlotsDto, { ...ok, userId: 'x' })).toEqual(['userId']);
    expect(await errs(SetDividendSlotsDto, { ...ok, quarter: '2026Q5' })).toEqual(['quarter']);
    expect(await errs(SetDividendSlotsDto, { ...ok, expiresAt: 'soon' })).toEqual(['expiresAt']);
    expect(await errs(SetDividendSlotsDto, { ...ok, expiresAt: '2027-01-01T00:00:00Z' })).toEqual([]);
    const t = { fromUserId: U1, toUserId: U2, slots: 2, reason: 'sold' };
    expect(await errs(TransferDividendSlotsDto, t)).toEqual([]);
    expect(await errs(TransferDividendSlotsDto, { ...t, slots: 0 })).toEqual(['slots']);
    expect(await errs(TransferDividendSlotsDto, { ...t, toUserId: 'nope' })).toEqual(['toUserId']);
  });
});

describe('reasons are trimmed and whitespace-only is rejected (rate, slots, transfer, settings)', () => {
  const U = '00000000-0000-4000-8000-000000000001';
  const cases: Array<[string, new () => object, object]> = [
    ['rate', CreateDividendRateDto, { ratePercent: 5, effectiveDate: '2026-12-01' }],
    ['slots', SetDividendSlotsDto, { userId: U, slots: 1 }],
    ['transfer', TransferDividendSlotsDto, { fromUserId: U, toUserId: U, slots: 1 }],
    ['settings', UpdateSettingDto, { value: 1 }],
  ];
  it.each(cases)('%s DTO', async (_n, cls, base) => {
    const make = (reason: string) => plainToInstance(cls as new () => { reason: string }, { ...base, reason });
    expect((await validate(make('     '))).map((e) => e.property)).toEqual(['reason']);
    expect((await validate(make('  ab  '))).map((e) => e.property)).toEqual(['reason']); // 2 chars once trimmed
    const ok = make('  because  ');
    expect(await validate(ok)).toEqual([]);
    expect(ok.reason).toBe('because');
  });
});
