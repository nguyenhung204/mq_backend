import { HttpStatus } from '@nestjs/common';
import { DomainException } from '../../common/errors/domain.exceptions';
import { ErrorCode } from '../../common/errors/error-codes';

export const dividendInvalid = (message: string, details?: unknown) =>
  new DomainException(ErrorCode.DIVIDEND_INPUT_INVALID, message, HttpStatus.BAD_REQUEST, details);

export const dividendUserNotFound = (userId: string) =>
  new DomainException(ErrorCode.DIVIDEND_USER_NOT_FOUND, `User not found: ${userId}`, HttpStatus.NOT_FOUND);

export const dividendRateConflict = (message: string, details?: unknown) =>
  new DomainException(ErrorCode.DIVIDEND_RATE_CONFLICT, message, HttpStatus.CONFLICT, details);

/** R8: the quarter is closed for edits. */
export const dividendQuarterLocked = (quarter: string, lockAt: Date) =>
  new DomainException(
    ErrorCode.DIVIDEND_QUARTER_LOCKED,
    `Quarter ${quarter} is locked and can no longer be edited`,
    HttpStatus.CONFLICT,
    { quarter, lockedAt: lockAt.toISOString() },
  );

export const dividendCapExceeded = (details: unknown) =>
  new DomainException(
    ErrorCode.DIVIDEND_SLOT_CAP_EXCEEDED,
    'The change exceeds a configured slot cap (maxSlotsPerAccount / maxTotalSlots)',
    HttpStatus.CONFLICT,
    details,
  );

export const dividendInsufficient = (message: string, details?: unknown) =>
  new DomainException(ErrorCode.DIVIDEND_SLOT_INSUFFICIENT, message, HttpStatus.CONFLICT, details);

/** C5: the automatic credit switch (dividendAutoCreditEnabled) is off: nothing is written, nothing is credited. */
export const dividendAutoCreditDisabled = () =>
  new DomainException(
    ErrorCode.DIVIDEND_AUTO_CREDIT_DISABLED,
    'Automatic dividend credit is switched off (setting dividendAutoCreditEnabled)',
    HttpStatus.CONFLICT,
  );

/** C5 (INV-D7): an unlocked quarter is never paid. */
export const dividendQuarterNotLocked = (quarter: string, lockAt: Date) =>
  new DomainException(
    ErrorCode.DIVIDEND_QUARTER_NOT_LOCKED,
    `Quarter ${quarter} is not locked yet and cannot be settled`,
    HttpStatus.CONFLICT,
    { quarter, lockAt: lockAt.toISOString() },
  );

/** C5: a FAILED settlement is terminal: it needs a manual review, never an automatic retry. */
export const dividendSettlementFailed = (quarter: string) =>
  new DomainException(
    ErrorCode.DIVIDEND_SETTLEMENT_FAILED,
    `The settlement of ${quarter} failed its reconciliation check and needs a manual review`,
    HttpStatus.CONFLICT,
    { quarter },
  );

export const dividendSettlementNotFound = (quarter: string) =>
  new DomainException(ErrorCode.DIVIDEND_SETTLEMENT_NOT_FOUND, `No dividend settlement for ${quarter}`, HttpStatus.NOT_FOUND);

export const dividendCreditNotFound = () =>
  new DomainException(ErrorCode.DIVIDEND_CREDIT_NOT_FOUND, 'Dividend credit not found', HttpStatus.NOT_FOUND);

/** C5 guard: the switch is on but dividendAutoCreditFromQuarter is not set: nothing may be settled. */
export const dividendAutoCreditFromRequired = () =>
  new DomainException(
    ErrorCode.DIVIDEND_AUTO_CREDIT_FROM_REQUIRED,
    'Set the first quarter to settle (setting dividendAutoCreditFromQuarter) before the automatic dividend credit can run',
    HttpStatus.CONFLICT,
  );

/** C5 guard: the quarter is earlier than dividendAutoCreditFromQuarter. */
export const dividendQuarterBeforeStart = (quarter: string, fromQuarter: string) =>
  new DomainException(
    ErrorCode.DIVIDEND_QUARTER_BEFORE_START,
    `Quarter ${quarter} is before the first quarter the automatic credit may settle (${fromQuarter})`,
    HttpStatus.CONFLICT,
    { quarter, fromQuarter },
  );

/** C5 (fix round 2): the fx rate that would convert the quarter to points is missing, invalid or stale: no snapshot is made. */
export const dividendFxRateUnusable = (details?: unknown) =>
  new DomainException(
    ErrorCode.DIVIDEND_FX_RATE_UNUSABLE,
    'The TWD to USD rate is missing, invalid or older than the allowed age: the dividend cannot be converted to points until a fresh rate is set',
    HttpStatus.CONFLICT,
    details,
  );
