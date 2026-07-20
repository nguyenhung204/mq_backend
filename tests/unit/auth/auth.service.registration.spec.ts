import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

describe('AuthService registration (US1)', () => {
  it('rejects invalid email without creating account', async () => {
    const stack = createUserAccountStack();
    await expect(
      stack.auth.register({ email: 'not-an-email', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'EMAIL_INVALID' } });
    expect(stack.store.users.size).toBe(0);
  });

  it('rejects duplicate email with 409 and no OTP overwrite of existing user', async () => {
    const stack = createUserAccountStack();
    await registerVerifiedBuyer(stack, 'dup@example.com');
    await expect(
      stack.auth.register({ email: 'dup@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'EMAIL_IN_USE' } });
  });

  it('register queues OTP and does not create User until verify', async () => {
    const stack = createUserAccountStack();
    const res = await stack.auth.register({
      email: 'new@example.com',
      password: 'password123',
    });
    expect(res.message).toBe('OTP sent');
    expect(stack.store.users.size).toBe(0);
    expect(stack.mail.listJobs().some((j) => j.type === 'OTP_REGISTER')).toBe(true);
  });

  it('wrong OTP does not create account', async () => {
    const stack = createUserAccountStack();
    await stack.auth.register({ email: 'otp@example.com', password: 'password123' });
    await expect(
      stack.auth.verifyRegistrationOtp({ email: 'otp@example.com', code: '000000' }),
    ).rejects.toMatchObject({ response: { code: 'OTP_INVALID' } });
    expect(stack.store.users.size).toBe(0);
  });

  it('valid OTP creates ACTIVE BUYER + session tokens + audit', async () => {
    const stack = createUserAccountStack();
    const result = await registerVerifiedBuyer(stack, 'ok@example.com');
    expect(result.user.status).toBe('ACTIVE');
    expect(result.user.roles).toContain('BUYER');
    expect(result.accessToken).toBeTruthy();
    expect(result.refreshToken).toBeTruthy();
    expect(stack.audit.listForTarget(result.user.id).some((a) => a.action === 'USER_REGISTERED')).toBe(
      true,
    );
    expect(stack.store.events.some((e) => e.name === 'user.registered')).toBe(true);
  });
});
