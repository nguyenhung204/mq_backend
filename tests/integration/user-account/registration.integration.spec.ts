import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

/** quickstart V1 — registration OTP → ACTIVE BUYER + tokens */
describe('integration/user-account registration (V1)', () => {
  it('new email → OTP → ACTIVE BUYER + tokens; invalid/duplicate/wrong OTP never creates account', async () => {
    const stack = createUserAccountStack();

    await expect(
      stack.auth.register({ email: 'bad', password: 'password123' }),
    ).rejects.toBeTruthy();
    expect(stack.store.users.size).toBe(0);

    await stack.auth.register({ email: 'v1@example.com', password: 'password123' });
    expect(stack.store.users.size).toBe(0);

    await expect(
      stack.auth.verifyRegistrationOtp({ email: 'v1@example.com', code: '111111' }),
    ).rejects.toBeTruthy();
    expect(stack.store.users.size).toBe(0);

    const code = stack.otp.peekLastOtpFromMail('v1@example.com');
    const session = await stack.auth.verifyRegistrationOtp({
      email: 'v1@example.com',
      code: code!,
    });
    expect(session.user.roles).toEqual(['BUYER']);
    expect(session.accessToken).toBeTruthy();

    await expect(
      stack.auth.register({ email: 'v1@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'EMAIL_IN_USE' } });
  });
});
