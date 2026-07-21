import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCode } from './error-codes';

export class DomainException extends HttpException {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    status: HttpStatus,
  ) {
    super({ error: { code, message } }, status);
  }
}

export class EmailAlreadyInUseException extends DomainException {
  constructor() {
    super(
      ErrorCode.EMAIL_ALREADY_IN_USE,
      'Email is already in use',
      HttpStatus.CONFLICT,
    );
  }
}

export class InvalidOtpException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVALID_OTP,
      'OTP is invalid or has expired',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class RegistrationNotFoundException extends DomainException {
  constructor() {
    super(
      ErrorCode.REGISTRATION_NOT_FOUND,
      'Registration session not found. Please register again',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class TooManyRequestsException extends DomainException {
  constructor(message = 'Too many requests. Please try again later') {
    super(ErrorCode.TOO_MANY_REQUESTS, message, HttpStatus.TOO_MANY_REQUESTS);
  }
}

export class InvalidCredentialsException extends DomainException {
  constructor() {
    super(
      ErrorCode.INVALID_CREDENTIALS,
      'Invalid email or password',
      HttpStatus.UNAUTHORIZED,
    );
  }
}

export class AccountLockedException extends DomainException {
  constructor() {
    super(ErrorCode.ACCOUNT_LOCKED, 'Account is locked', HttpStatus.FORBIDDEN);
  }
}

export class IncorrectPasswordException extends DomainException {
  constructor() {
    super(
      ErrorCode.INCORRECT_PASSWORD,
      'Current password is incorrect',
      HttpStatus.BAD_REQUEST,
    );
  }
}

export class UserNotFoundException extends DomainException {
  constructor() {
    super(ErrorCode.USER_NOT_FOUND, 'User not found', HttpStatus.NOT_FOUND);
  }
}

export class ForbiddenActionException extends DomainException {
  constructor(message = 'You do not have permission to perform this action') {
    super(ErrorCode.FORBIDDEN, message, HttpStatus.FORBIDDEN);
  }
}

export class InvalidAvatarException extends DomainException {
  constructor(
    message = 'Avatar must be a valid image (JPEG, PNG, WebP, or GIF)',
  ) {
    super(ErrorCode.INVALID_AVATAR, message, HttpStatus.BAD_REQUEST);
  }
}

export class AvatarTooLargeException extends DomainException {
  constructor(maxBytes = 5 * 1024 * 1024) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    super(
      ErrorCode.AVATAR_TOO_LARGE,
      `Avatar must be smaller than ${mb}MB`,
      HttpStatus.BAD_REQUEST,
    );
  }
}
