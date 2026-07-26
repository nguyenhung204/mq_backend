import { ErrorCode } from './error-codes';

describe('ErrorCode', () => {
  it('exposes stable string values for API clients', () => {
    expect(ErrorCode.INVALID_OTP).toBe('INVALID_OTP');
    expect(ErrorCode.EMAIL_ALREADY_IN_USE).toBe('EMAIL_ALREADY_IN_USE');
    expect(Object.values(ErrorCode)).toContain('UNAUTHORIZED');
    expect(Object.values(ErrorCode)).toContain('IDEMPOTENCY_KEY_REQUIRED');
    expect(Object.values(ErrorCode)).toContain('IDEMPOTENCY_KEY_REUSE_MISMATCH');
    expect(Object.values(ErrorCode)).toContain('IDEMPOTENCY_REQUEST_IN_PROGRESS');
    expect(Object.values(ErrorCode)).toContain('PROMO_NOT_FOUND');
    expect(Object.values(ErrorCode)).toContain('BANNER_NOT_FOUND');
    expect(Object.values(ErrorCode)).toContain('MEDIA_FOLDER_NOT_FOUND');
  });
});
