import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';
import {
  DEFAULT_MAX_MONEY,
  parseStrictDecimalString,
} from './money.util';

export interface IsMoneyStringOptions {
  allowZero?: boolean;
  allowNegative?: boolean;
  maxDecimals?: number;
  wholeOnly?: boolean;
  maxValue?: string;
  minValue?: string;
}

export interface IsStrictIntOptions {
  min?: number;
  max?: number;
}

function normalizeFiniteNumberToString(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return value;
}

/**
 * Strict money/decimal validator:
 * - Rejects "", null, undefined (unless @IsOptional/@ValidateIf), arrays, objects, booleans
 * - Rejects NaN, Infinity, scientific notation ("1e5"), "+", commas, currency symbols, excess decimals
 * - Normalizes finite JSON numbers to string WITHOUT passing strings through Number()/parseFloat()
 * - Emits stable error codes: AMOUNT_INVALID, AMOUNT_NOT_POSITIVE, AMOUNT_TOO_LARGE, AMOUNT_TOO_MANY_DECIMALS
 */
export function IsMoneyString(
  options: IsMoneyStringOptions = {},
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  const resolved: Required<
    Pick<IsMoneyStringOptions, 'allowZero' | 'allowNegative' | 'maxDecimals' | 'maxValue'>
  > &
    Pick<IsMoneyStringOptions, 'minValue' | 'wholeOnly'> = {
    allowZero: options.allowZero ?? false,
    allowNegative: options.allowNegative ?? false,
    maxDecimals: options.maxDecimals ?? 2,
    maxValue: options.maxValue ?? DEFAULT_MAX_MONEY,
    minValue: options.minValue,
    wholeOnly: options.wholeOnly,
  };

  const validatorDecorator: PropertyDecorator = (
    target: object,
    propertyKey: string | symbol,
  ) => {
    registerDecorator({
      name: 'isMoneyString',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [resolved],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const opts = args.constraints[0] as typeof resolved;
          return parseStrictDecimalString(value, opts).ok;
        },
        defaultMessage(args: ValidationArguments) {
          const opts = args.constraints[0] as typeof resolved;
          const res = parseStrictDecimalString(args.value, opts);
          if (!res.ok) {
            return `${args.property}: ${res.message}`;
          }
          return `${args.property}: AMOUNT_INVALID`;
        },
      },
    });
  };

  return applyDecorators(
    Transform(({ value }) => normalizeFiniteNumberToString(value), {
      toClassOnly: true,
    }),
    validatorDecorator,
  );
}

/**
 * Strict integer validator that NEVER coerces "", null, false, true, or floats via @Type(() => Number).
 * Accepts finite safe integer JSON numbers or strict integer strings (optional leading '-' when min < 0).
 */
export function IsStrictInt(
  options: IsStrictIntOptions = {},
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  const min = options.min ?? 0;
  const max = options.max ?? Number.MAX_SAFE_INTEGER;

  const parseStrictInt = (value: unknown): { ok: true; value: number } | { ok: false; message: string } => {
    let num: number;
    if (typeof value === 'number') {
      if (!Number.isSafeInteger(value)) {
        return { ok: false, message: 'AMOUNT_INVALID: must be a safe integer' };
      }
      num = value;
    } else if (typeof value === 'string') {
      if (!/^-?\d+$/.test(value)) {
        return { ok: false, message: 'AMOUNT_INVALID: must be an integer' };
      }
      num = Number(value);
      if (!Number.isSafeInteger(num)) {
        return { ok: false, message: 'AMOUNT_TOO_LARGE: integer out of safe range' };
      }
    } else {
      return { ok: false, message: 'AMOUNT_INVALID: must be an integer' };
    }

    if (num < min) {
      return {
        ok: false,
        message:
          min > 0 && num <= 0
            ? `AMOUNT_NOT_POSITIVE: must be at least ${min}`
            : `AMOUNT_INVALID: must be at least ${min}`,
      };
    }
    if (num > max) {
      return {
        ok: false,
        message: `AMOUNT_TOO_LARGE: must not exceed ${max}`,
      };
    }
    return { ok: true, value: num };
  };

  const validatorDecorator: PropertyDecorator = (
    target: object,
    propertyKey: string | symbol,
  ) => {
    registerDecorator({
      name: 'isStrictInt',
      target: target.constructor,
      propertyName: String(propertyKey),
      constraints: [{ min, max }],
      options: validationOptions,
      validator: {
        validate(value: unknown) {
          return parseStrictInt(value).ok;
        },
        defaultMessage(args: ValidationArguments) {
          const res = parseStrictInt(args.value);
          if (!res.ok) {
            return `${args.property}: ${res.message}`;
          }
          return `${args.property}: AMOUNT_INVALID`;
        },
      },
    });
  };

  return applyDecorators(
    Transform(
      ({ value }) => {
        if (typeof value === 'string' && /^-?\d+$/.test(value)) {
          const n = Number(value);
          if (Number.isSafeInteger(n)) return n;
        }
        return value;
      },
      { toClassOnly: true },
    ),
    validatorDecorator,
  );
}
