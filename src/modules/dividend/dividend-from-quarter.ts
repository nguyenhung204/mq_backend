/**
 * C5 guard setting `dividendAutoCreditFromQuarter`: the first quarter the automatic credit may settle, encoded YYYYQ as an
 * integer (20264 = 2026 Q4). Strict: year 2000..2100, quarter digit 1..4.
 */
export const FROM_QUARTER_MIN = 20001;
export const FROM_QUARTER_MAX = 21004;

export function isValidFromQuarterCode(code: unknown): code is number {
  return (
    typeof code === 'number' &&
    Number.isInteger(code) &&
    code >= FROM_QUARTER_MIN &&
    code <= FROM_QUARTER_MAX &&
    code % 10 >= 1 &&
    code % 10 <= 4
  );
}

/** 20264 -> '2026Q4' */
export function fromQuarterCodeToKey(code: number): string {
  return `${Math.floor(code / 10)}Q${code % 10}`;
}

/** '2026Q4' -> 20264 */
export function quarterKeyToFromCode(key: string): number {
  return Number(key.slice(0, 4)) * 10 + Number(key.slice(5));
}
