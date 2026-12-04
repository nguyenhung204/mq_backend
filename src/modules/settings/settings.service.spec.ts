import { isMutatingAction } from '../../infra/logging/audit-actions';
import { SystemSettingHistory } from './entities/system-setting-history.entity';
import { SystemSetting } from './entities/system-setting.entity';
import {
  isSettingKey,
  SETTING_DEFS,
  SETTING_KEYS,
  validateSettingValue,
} from './settings.registry';
import { SETTINGS_CACHE_TTL_MS, SettingsService } from './settings.service';

type StoredRow = { key: string; value: unknown; updatedBy: string | null; updatedAt: Date };

function harness() {
  const rows = new Map<string, StoredRow>();
  const history: Array<Record<string, unknown>> = [];
  const state = { finds: 0, hold: null as null | Promise<void> };
  const manager = {
    query: jest.fn(),
    findOne: jest.fn(async (_e: unknown, o: { where: { key: string } }) => {
      const r = rows.get(o.where.key);
      return r ? { ...r } : null;
    }),
    save: jest.fn(async (_e: unknown, row: StoredRow) => {
      const saved = { ...row, updatedAt: new Date('2026-11-15T00:00:00Z') };
      rows.set(row.key, saved);
      return saved;
    }),
    insert: jest.fn(async (_e: unknown, row: Record<string, unknown>) => {
      history.push(row);
    }),
  };
  const repoFor = (entity: unknown) =>
    entity === SystemSetting
      ? {
          find: jest.fn(async () => {
            state.finds += 1;
            const snapshot = [...rows.values()].map((r) => ({ ...r }));
            if (state.hold) await state.hold;
            return snapshot;
          }),
        }
      : {
          find: jest.fn(async () => [...history].reverse().map((h, i) => ({
            id: `h${i}`,
            ...h,
            at: new Date('2026-11-15T00:00:00Z'),
          }))),
        };
  const dataSource = {
    transaction: jest.fn(async (cb: (m: typeof manager) => unknown) => cb(manager)),
    getRepository: jest.fn(repoFor),
  };
  const audit = { info: jest.fn() };
  const svc = new SettingsService(dataSource as never, audit as never);
  return { svc, rows, history, manager, dataSource, audit, state };
}

const actor = { id: 'admin-1' } as never;

describe('settings registry', () => {
  it('every default satisfies its own schema and null only appears where allowed', () => {
    for (const key of SETTING_KEYS) {
      expect({ key, err: validateSettingValue(key, SETTING_DEFS[key].default) }).toEqual({ key, err: null });
      const def = SETTING_DEFS[key];
      if (def.kind !== 'bool') expect(def.min).toBeLessThanOrEqual(def.max);
    }
  });

  it('declares exactly the phase-A keys plus the C1-8 tax keys and the C4 sub-account keys', () => {
    expect([...SETTING_KEYS].sort()).toEqual(
      ['dividendAutoCreditEnabled', 'dividendAutoCreditFromQuarter', 'dividendEditWindowDays', 'loyaltyBonusEnabled', 'maxSlotsPerAccount', 'maxSubAccountDepth', 'maxSubAccountsPerAccount', 'maxTotalSlots', 'proofStaleAutoCancelDays', 'refundOverdueDays', 'shippingFeeTwd', 'subAccountCreationsPerHour', 'taxEnabled', 'taxRatePercent', 'withdrawMaxPerMonth', 'withdrawMinGapDays', 'withdrawMinPoints'],
    );
    expect(isSettingKey('toString')).toBe(false);
    expect(isSettingKey('__proto__')).toBe(false);
  });

  it.each([
    ['dividendEditWindowDays', 0, null],
    ['dividendEditWindowDays', 365, null],
    ['dividendEditWindowDays', 366, 'between'],
    ['dividendEditWindowDays', -1, 'between'],
    ['dividendEditWindowDays', 1.5, 'integer'],
    ['dividendEditWindowDays', '15', 'integer'],
    ['dividendEditWindowDays', NaN, 'integer'],
    ['dividendEditWindowDays', Infinity, 'integer'],
    ['dividendEditWindowDays', undefined, 'integer'],
    ['dividendEditWindowDays', null, null],
    ['withdrawMinPoints', 1500, 'multiple of 1000'],
    ['withdrawMinPoints', 0, 'between'],
    ['withdrawMinPoints', 5000, null],
    ['proofStaleAutoCancelDays', 0, 'between'],
    ['proofStaleAutoCancelDays', 1, null],
    ['proofStaleAutoCancelDays', 365, null],
    ['proofStaleAutoCancelDays', 366, 'between'],
    ['maxSlotsPerAccount', 0, 'between'],
    ['maxSlotsPerAccount', 1, null],
    ['maxTotalSlots', 0, 'between'],
    ['maxTotalSlots', null, null],
    // C1-8 bool + decimal kinds
    ['dividendAutoCreditFromQuarter', 20264, null],
    ['dividendAutoCreditFromQuarter', 20001, null],
    ['dividendAutoCreditFromQuarter', 21004, null],
    ['dividendAutoCreditFromQuarter', null, null],
    ['dividendAutoCreditFromQuarter', 20265, 'quarter digit'],
    ['dividendAutoCreditFromQuarter', 20260, 'quarter digit'],
    ['dividendAutoCreditFromQuarter', 20269, 'quarter digit'],
    ['dividendAutoCreditFromQuarter', 19994, 'between'],
    ['dividendAutoCreditFromQuarter', 21011, 'between'],
    ['dividendAutoCreditFromQuarter', 2026, 'between'],
    ['dividendAutoCreditFromQuarter', 20264.5, 'integer'],
    ['dividendAutoCreditFromQuarter', '20264', 'integer'],
    ['dividendAutoCreditFromQuarter', true, 'integer'],
    ['dividendAutoCreditEnabled', true, null],
    ['dividendAutoCreditEnabled', false, null],
    ['dividendAutoCreditEnabled', 'true', 'true or false'],
    ['dividendAutoCreditEnabled', null, 'cannot be null'],
    ['taxEnabled', true, null],
    ['taxEnabled', false, null],
    ['taxEnabled', 1, 'true or false'],
    ['taxEnabled', 'true', 'true or false'],
    ['taxEnabled', null, 'cannot be null'],
    ['taxRatePercent', 0, null],
    ['taxRatePercent', 5, null],
    ['taxRatePercent', 5.25, null],
    ['taxRatePercent', 100, null],
    ['taxRatePercent', 100.01, 'between'],
    ['taxRatePercent', -0.01, 'at most 2 decimals'],
    ['taxRatePercent', 5.255, 'at most 2 decimals'],
    ['taxRatePercent', 1e-7, 'at most 2 decimals'],
    ['taxRatePercent', NaN, 'at most 2 decimals'],
    ['taxRatePercent', Infinity, 'at most 2 decimals'],
    ['taxRatePercent', '5', 'at most 2 decimals'],
    ['taxRatePercent', null, 'cannot be null'],
  ] as const)('validate %s = %p', (key, value, expected) => {
    const err = validateSettingValue(key, value);
    if (expected === null) expect(err).toBeNull();
    else expect(err).toContain(expected);
  });
});

describe('SettingsService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-11-15T00:00:00Z'));
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns the registry default when nothing is stored, and the list marks isDefault', async () => {
    const h = harness();
    await expect(h.svc.get('proofStaleAutoCancelDays')).resolves.toBeNull();
    const list = await h.svc.list();
    expect(list.map((s) => s.key).sort()).toEqual([...SETTING_KEYS].sort());
    expect(list.every((s) => s.isDefault && s.value === SETTING_DEFS[s.key].default)).toBe(true);
    // C1-6: maxSlotsPerAccount defaults to 100; tax is off (C1-8); everything else stays null
    expect(list.filter((s) => s.value !== null).map((s) => [s.key, s.value]).sort()).toEqual([
      ['dividendAutoCreditEnabled', false],
      ['loyaltyBonusEnabled', false],
      ['maxSlotsPerAccount', 100],
      ['maxSubAccountDepth', 20],
      ['maxSubAccountsPerAccount', 100],
      ['shippingFeeTwd', 5],
      ['subAccountCreationsPerHour', 30],
      ['taxEnabled', false],
      ['taxRatePercent', 0],
      ['withdrawMaxPerMonth', 2],
      ['withdrawMinGapDays', 14],
      ['withdrawMinPoints', 1000],
    ]);
    expect(list.find((s) => s.key === 'proofStaleAutoCancelDays')?.nullMeaning).toMatch(/disabled/i);
  });

  it('C1-6: maxSlotsPerAccount defaults to 100; an explicitly stored null still means no cap', async () => {
    const h = harness();
    await expect(h.svc.get('maxSlotsPerAccount')).resolves.toBe(100);
    await expect(h.svc.get('maxTotalSlots')).resolves.toBeNull();
    await h.svc.set(actor, 'maxSlotsPerAccount', null, 'no cap');
    await expect(h.svc.get('maxSlotsPerAccount')).resolves.toBeNull();
  });

  it('C1-8: tax defaults to off / 0%, the bps helper is 0 while off, and a stored false is a stored value (not the default)', async () => {
    const h = harness();
    await expect(h.svc.get('taxEnabled')).resolves.toBe(false);
    await expect(h.svc.get('taxRatePercent')).resolves.toBe(0);
    await expect(h.svc.getDividendTaxRateBps()).resolves.toBe(0);
    await h.svc.set(actor, 'taxRatePercent', 5.25, '5.25 percent');
    await expect(h.svc.getDividendTaxRateBps()).resolves.toBe(0); // still off
    await h.svc.set(actor, 'taxEnabled', true, 'client wants tax excluded');
    await expect(h.svc.getDividendTaxRateBps()).resolves.toBe(525);
    const view = (await h.svc.list()).find((s) => s.key === 'taxEnabled');
    expect(view).toMatchObject({ kind: 'bool', min: null, max: null, value: true, isDefault: false });
    const again = await h.svc.set(actor, 'taxEnabled', true, 'same value');
    expect(again.changed).toBe(false);
    const off = await h.svc.set(actor, 'taxEnabled', false, 'turn it off again');
    expect(off.changed).toBe(true);
    await expect(h.svc.getDividendTaxRateBps()).resolves.toBe(0);
    await expect(h.svc.set(actor, 'taxEnabled', 'yes', 'bad type')).rejects.toMatchObject({ response: { error: { code: 'SETTING_INVALID' } } });
  });

  it('dividendEditWindowDays null is read as 0 days; a stored value is used as is', async () => {
    const h = harness();
    await expect(h.svc.getDividendEditWindowDays()).resolves.toBe(0);
    await h.svc.set(actor, 'dividendEditWindowDays', 15, 'client said 15');
    await expect(h.svc.getDividendEditWindowDays()).resolves.toBe(15);
  });

  it('set stores the value, writes one history row, audits before/after and invalidates the cache', async () => {
    const h = harness();
    await expect(h.svc.get('maxTotalSlots')).resolves.toBeNull(); // primes the cache
    const res = await h.svc.set(actor, 'maxTotalSlots', 100, 'cap at 100');
    expect(res.changed).toBe(true);
    expect(res.setting.value).toBe(100);
    expect(h.history).toEqual([
      { key: 'maxTotalSlots', oldValue: null, newValue: 100, changedBy: 'admin-1', reason: 'cap at 100', at: expect.any(Function) },
    ]);
    // N3: the history instant is the statement time inside the advisory lock, not the transaction start
    expect((h.history[0].at as () => string)()).toBe('clock_timestamp()');
    expect(h.manager.insert).toHaveBeenCalledWith(SystemSettingHistory, expect.anything());
    expect(h.audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.settings.update',
        resourceId: 'maxTotalSlots',
        reason: 'cap at 100',
        before: { value: null },
        after: { value: 100 },
      }),
    );
    // no TTL wait: the write itself dropped the cache
    await expect(h.svc.get('maxTotalSlots')).resolves.toBe(100);
    expect(isMutatingAction('admin.settings.update')).toBe(true);
  });

  it('serialises writers of one key with an advisory lock taken before the read', async () => {
    const h = harness();
    await h.svc.set(actor, 'maxSlotsPerAccount', 5, 'cap');
    const lockOrder = h.manager.query.mock.invocationCallOrder[0];
    expect(h.manager.query.mock.calls[0][0]).toMatch(/pg_advisory_xact_lock/);
    expect(h.manager.query.mock.calls[0][1]).toEqual(['system_settings:maxSlotsPerAccount']);
    expect(lockOrder).toBeLessThan(h.manager.findOne.mock.invocationCallOrder[0]);
  });

  it('setting the same value again is a no-op: no history row, no audit, no second write', async () => {
    const h = harness();
    await h.svc.set(actor, 'maxTotalSlots', 7, 'first');
    h.audit.info.mockClear();
    const again = await h.svc.set(actor, 'maxTotalSlots', 7, 'again');
    expect(again.changed).toBe(false);
    expect(h.history).toHaveLength(1);
    expect(h.audit.info).not.toHaveBeenCalled();
    expect(h.manager.save).toHaveBeenCalledTimes(1);
  });

  it('can set a nullable key back to null (disable) and records old -> null', async () => {
    const h = harness();
    await h.svc.set(actor, 'proofStaleAutoCancelDays', 3, 'on');
    await h.svc.set(actor, 'proofStaleAutoCancelDays', null, 'off');
    expect(h.history.map((r) => [r.oldValue, r.newValue])).toEqual([[null, 3], [3, null]]);
    await expect(h.svc.get('proofStaleAutoCancelDays')).resolves.toBeNull();
  });

  it.each([
    ['dividendEditWindowDays', 366],
    ['dividendEditWindowDays', 1.5],
    ['dividendEditWindowDays', '15'],
    ['proofStaleAutoCancelDays', 0],
    ['maxTotalSlots', -3],
    ['maxTotalSlots', undefined],
  ] as const)('rejects %s = %p with 400 SETTING_INVALID and writes nothing', async (key, value) => {
    const h = harness();
    await expect(h.svc.set(actor, key, value, 'why')).rejects.toMatchObject({
      status: 400,
      response: { error: { code: 'SETTING_INVALID' } },
    });
    expect(h.dataSource.transaction).not.toHaveBeenCalled();
    expect(h.history).toHaveLength(0);
    expect(h.audit.info).not.toHaveBeenCalled();
  });

  it('rejects an unknown key with 404 SETTING_NOT_FOUND (also for prototype names)', async () => {
    const h = harness();
    for (const key of ['nope', '__proto__', 'constructor']) {
      await expect(h.svc.set(actor, key, 1, 'why')).rejects.toMatchObject({
        status: 404,
        response: { error: { code: 'SETTING_NOT_FOUND' } },
      });
    }
    await expect(h.svc.getView('nope')).rejects.toMatchObject({ status: 404 });
    await expect(h.svc.history('nope')).rejects.toMatchObject({ status: 404 });
  });

  it('caches reads for the TTL and reloads after it', async () => {
    const h = harness();
    await h.svc.get('maxTotalSlots');
    await h.svc.get('maxSlotsPerAccount');
    expect(h.state.finds).toBe(1);
    jest.setSystemTime(new Date(Date.now() + SETTINGS_CACHE_TTL_MS - 1));
    await h.svc.get('maxTotalSlots');
    expect(h.state.finds).toBe(1);
    jest.setSystemTime(new Date(Date.now() + 2));
    await h.svc.get('maxTotalSlots');
    expect(h.state.finds).toBe(2);
  });

  it('a read that started before a write cannot put its stale snapshot back into the cache', async () => {
    const h = harness();
    let release!: () => void;
    h.state.hold = new Promise<void>((r) => (release = r));
    const stale = h.svc.get('maxTotalSlots'); // snapshot taken (empty), then held
    await Promise.resolve();
    h.state.hold = null;
    await h.svc.set(actor, 'maxTotalSlots', 9, 'write during read');
    release();
    await expect(stale).resolves.toBeNull();
    await expect(h.svc.get('maxTotalSlots')).resolves.toBe(9);
  });

  it('history is read from the history table, newest first, with the limit bounded', async () => {
    const h = harness();
    await h.svc.set(actor, 'maxTotalSlots', 1, 'a');
    await h.svc.set(actor, 'maxTotalSlots', 2, 'b');
    const items = await h.svc.history('maxTotalSlots', 9999);
    expect(items.map((i) => i.newValue)).toEqual([2, 1]);
    const results = h.dataSource.getRepository.mock.results;
    const repo = results[results.length - 1].value as { find: jest.Mock };
    expect(repo.find).toHaveBeenCalledWith(expect.objectContaining({ take: 200, order: { at: 'DESC' } }));
  });
});
