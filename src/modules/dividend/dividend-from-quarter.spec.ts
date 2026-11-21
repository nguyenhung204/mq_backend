import { SETTING_DEFS, validateSettingValue } from '../settings/settings.registry';
import { FROM_QUARTER_MAX, FROM_QUARTER_MIN, fromQuarterCodeToKey, isValidFromQuarterCode, quarterKeyToFromCode } from './dividend-from-quarter';

describe('dividendAutoCreditFromQuarter encoding', () => {
  it('round-trips and the registry validation agrees with the helper on a sweep of values', () => {
    expect(fromQuarterCodeToKey(20264)).toBe('2026Q4');
    expect(quarterKeyToFromCode('2026Q4')).toBe(20264);
    expect(SETTING_DEFS.dividendAutoCreditFromQuarter).toMatchObject({ kind: 'int', nullable: true, default: null, min: FROM_QUARTER_MIN, max: FROM_QUARTER_MAX });
    for (let v = 19990; v <= 21020; v += 1) {
      expect({ v, registryOk: validateSettingValue('dividendAutoCreditFromQuarter', v) === null }).toEqual({ v, registryOk: isValidFromQuarterCode(v) });
    }
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, 20264.5, '20264', null, undefined, true, {}]) expect(isValidFromQuarterCode(bad)).toBe(false);
    expect(validateSettingValue('dividendAutoCreditFromQuarter', null)).toBeNull(); // null = not set is storable
    expect(isValidFromQuarterCode(20001)).toBe(true);
    expect(isValidFromQuarterCode(21004)).toBe(true);
    expect(isValidFromQuarterCode(21014)).toBe(false);
    expect(isValidFromQuarterCode(20000)).toBe(false);
  });
});
