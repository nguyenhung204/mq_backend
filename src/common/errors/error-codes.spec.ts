import { ErrorCode } from './error-codes';

describe('ErrorCode', () => {
  it('exposes stable string values for API clients', () => {
    expect(ErrorCode.INVALID_OTP).toBe('INVALID_OTP');
    expect(ErrorCode.EMAIL_ALREADY_IN_USE).toBe('EMAIL_ALREADY_IN_USE');
    expect(Object.values(ErrorCode)).toContain('UNAUTHORIZED');
  });
});
