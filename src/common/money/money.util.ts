export type MoneyErrorCode =
  | 'AMOUNT_INVALID'
  | 'AMOUNT_NOT_POSITIVE'
  | 'AMOUNT_TOO_LARGE'
  | 'AMOUNT_TOO_MANY_DECIMALS';

export interface ParseStrictDecimalOptions {
  maxDecimals?: number;
  /** MQ-07: money and points are whole numbers; "100.00" passes, "100.50" is refused. */
  wholeOnly?: boolean;
  allowZero?: boolean;
  allowNegative?: boolean;
  maxValue?: string;
  minValue?: string;
}

export type ParseStrictDecimalResult =
  | {
      ok: true;
      canonical: string;
      scaled: bigint;
      decimals: number;
    }
  | {
      ok: false;
      code: MoneyErrorCode;
      message: string;
    };

const STRICT_DECIMAL_RE = /^-?\d+(?:\.\d+)?$/;
export const DEFAULT_MAX_MONEY = '999999999999.99';

function scaleDecimalParts(
  intPart: string,
  fracPart: string,
  isNegative: boolean,
  targetDecimals: number,
): bigint {
  const paddedFrac = fracPart.padEnd(targetDecimals, '0');
  const absScaled = BigInt(intPart + paddedFrac);
  if (absScaled === 0n) return 0n;
  return isNegative ? -absScaled : absScaled;
}

function compareWithBound(
  scaled: bigint,
  decimals: number,
  bound: string,
): number {
  const isNeg = bound.startsWith('-');
  const unsigned = isNeg ? bound.slice(1) : bound;
  const [bInt, bFrac = ''] = unsigned.split('.');
  const commonDecimals = Math.max(decimals, bFrac.length);
  const scaledA = scaled * 10n ** BigInt(commonDecimals - decimals);
  const scaledB = scaleDecimalParts(bInt, bFrac, isNeg, commonDecimals);
  if (scaledA < scaledB) return -1;
  if (scaledA > scaledB) return 1;
  return 0;
}

export function parseStrictDecimalString(
  raw: unknown,
  opts: ParseStrictDecimalOptions = {},
): ParseStrictDecimalResult {
  const maxDecimals = opts.maxDecimals ?? 2;
  const allowZero = opts.allowZero ?? false;
  const allowNegative = opts.allowNegative ?? false;
  const maxValue = opts.maxValue !== undefined ? opts.maxValue : DEFAULT_MAX_MONEY;

  let str: string;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return {
        ok: false,
        code: 'AMOUNT_INVALID',
        message: 'AMOUNT_INVALID: must be a finite decimal number',
      };
    }
    str = String(raw);
  } else if (typeof raw === 'string') {
    str = raw;
  } else {
    return {
      ok: false,
      code: 'AMOUNT_INVALID',
      message: 'AMOUNT_INVALID: must be a decimal string or finite number',
    };
  }

  if (str.length > 64) {
    return {
      ok: false,
      code: 'AMOUNT_TOO_LARGE',
      message: 'AMOUNT_TOO_LARGE: input exceeds maximum length of 64 characters',
    };
  }

  if (!STRICT_DECIMAL_RE.test(str)) {
    return {
      ok: false,
      code: 'AMOUNT_INVALID',
      message: 'AMOUNT_INVALID: invalid decimal format',
    };
  }

  const isNegative = str.startsWith('-');
  const unsigned = isNegative ? str.slice(1) : str;
  const [intPart, fracPart = ''] = unsigned.split('.');

  if (fracPart.length > maxDecimals) {
    return {
      ok: false,
      code: 'AMOUNT_TOO_MANY_DECIMALS',
      message: `AMOUNT_TOO_MANY_DECIMALS: maximum ${maxDecimals} decimal places allowed`,
    };
  }

  if (opts.wholeOnly && /[1-9]/.test(fracPart)) {
    return {
      ok: false,
      code: 'AMOUNT_TOO_MANY_DECIMALS',
      message: 'AMOUNT_TOO_MANY_DECIMALS: only whole numbers are allowed',
    };
  }

  const scaled = scaleDecimalParts(intPart, fracPart, isNegative, maxDecimals);

  if (isNegative && scaled === 0n) {
    return {
      ok: false,
      code: 'AMOUNT_INVALID',
      message: 'AMOUNT_INVALID: negative zero is not allowed',
    };
  }

  if (scaled < 0n && !allowNegative) {
    return {
      ok: false,
      code: 'AMOUNT_NOT_POSITIVE',
      message: 'AMOUNT_NOT_POSITIVE: amount must not be negative',
    };
  }

  if (scaled === 0n && !allowZero) {
    return {
      ok: false,
      code: 'AMOUNT_NOT_POSITIVE',
      message: 'AMOUNT_NOT_POSITIVE: amount must be greater than zero',
    };
  }

  if (maxValue !== '' && compareWithBound(scaled, maxDecimals, maxValue) > 0) {
    return {
      ok: false,
      code: 'AMOUNT_TOO_LARGE',
      message: `AMOUNT_TOO_LARGE: amount must not exceed ${maxValue}`,
    };
  }

  if (opts.minValue !== undefined && opts.minValue !== '') {
    if (compareWithBound(scaled, maxDecimals, opts.minValue) < 0) {
      return {
        ok: false,
        code: scaled < 0n && allowNegative ? 'AMOUNT_TOO_LARGE' : 'AMOUNT_NOT_POSITIVE',
        message:
          scaled < 0n && allowNegative
            ? `AMOUNT_TOO_LARGE: amount must be at least ${opts.minValue}`
            : `AMOUNT_NOT_POSITIVE: amount must be at least ${opts.minValue}`,
      };
    }
  }

  return {
    ok: true,
    canonical: centsBigIntToString(scaled, maxDecimals),
    scaled,
    decimals: maxDecimals,
  };
}

export function parseDecimalToCentsBigInt(
  raw: string | number,
  decimals = 2,
): bigint {
  const res = parseStrictDecimalString(raw, {
    maxDecimals: decimals,
    allowZero: true,
    allowNegative: true,
    maxValue: '',
  });
  if (!res.ok) {
    throw new Error(res.message);
  }
  return res.scaled;
}

export function centsBigIntToString(cents: bigint, decimals = 2): string {
  const isNeg = cents < 0n;
  const abs = isNeg ? -cents : cents;
  const sign = isNeg ? '-' : '';
  if (decimals === 0) {
    return `${sign}${abs.toString()}`;
  }
  const factor = 10n ** BigInt(decimals);
  const intPart = abs / factor;
  const fracPart = (abs % factor).toString().padStart(decimals, '0');
  return `${sign}${intPart.toString()}.${fracPart}`;
}

export function addCents(a: bigint, b: bigint): bigint {
  return a + b;
}

export function subCents(a: bigint, b: bigint): bigint {
  return a - b;
}

export function mulCentsInt(cents: bigint, qty: number | bigint): bigint {
  if (typeof qty === 'bigint') {
    return cents * qty;
  }
  if (!Number.isInteger(qty) || !Number.isSafeInteger(qty)) {
    throw new Error('AMOUNT_INVALID: quantity must be a safe integer');
  }
  return cents * BigInt(qty);
}

/**
 * MQ-07: an amount as people read it (notifications, mails, CSV): the fraction is cut toward zero, never rounded.
 * "-70.00" -> "-70", "99.95" -> "99". Anything that is not a plain decimal is returned unchanged.
 */
export function wholeText(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  const m = /^(-?\d+)(?:\.\d+)?$/.exec(text);
  if (!m) return text;
  return m[1] === '-0' ? '0' : m[1];
}
