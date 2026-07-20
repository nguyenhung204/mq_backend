import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

/** quickstart V4 — profile / email OTP / password */
describe('integration/user-account profile (V4)', () => {
  it('name update; email OTP flow; wrong OTP blocked; password change rules', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'v4@example.com', 'password123');

    const me = await stack.users.updateProfile(buyer.user.id, { fullName: 'V4 User' });
    expect(me.fullName).toBe('V4 User');

    await stack.users.requestEmailChangeOtp(buyer.user.id, 'v4-new@example.com');
    await expect(
      stack.users.verifyEmailChangeOtp(buyer.user.id, 'v4-new@example.com', '999999'),
    ).rejects.toBeTruthy();

    const code = stack.otp.peekLastOtpFromMail('v4-new@example.com');
    const updated = await stack.users.verifyEmailChangeOtp(
      buyer.user.id,
      'v4-new@example.com',
      code!,
    );
    expect(updated.email).toBe('v4-new@example.com');

    await expect(
      stack.users.changePassword(buyer.user.id, 'wrong', 'newpassword1'),
    ).rejects.toBeTruthy();
    await stack.users.changePassword(buyer.user.id, 'password123', 'newpassword1');
    const session = await stack.auth.signIn({
      email: 'v4-new@example.com',
      password: 'newpassword1',
    });
    expect(session.accessToken).toBeTruthy();
  });
});
