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
