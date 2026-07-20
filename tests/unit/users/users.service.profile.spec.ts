import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

describe('UsersService profile (US4)', () => {
  it('updates fullName', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'profile@example.com');
    const me = await stack.users.updateProfile(buyer.user.id, { fullName: 'New Name' });
    expect(me.fullName).toBe('New Name');
  });

  it('email change requires OTP; wrong OTP blocked', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'old@example.com');
    await stack.users.requestEmailChangeOtp(buyer.user.id, 'new@example.com');
    await expect(
      stack.users.verifyEmailChangeOtp(buyer.user.id, 'new@example.com', '000000'),
    ).rejects.toMatchObject({ response: { code: 'OTP_INVALID' } });
    expect(stack.authRepo.findUserById(buyer.user.id)!.email).toBe('old@example.com');
  });

  it('email change with valid OTP updates email', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'old2@example.com');
    await stack.users.requestEmailChangeOtp(buyer.user.id, 'fresh@example.com');
    const code = stack.otp.peekLastOtpFromMail('fresh@example.com');
    const me = await stack.users.verifyEmailChangeOtp(buyer.user.id, 'fresh@example.com', code!);
    expect(me.email).toBe('fresh@example.com');
  });

  it('rejects email already used by another account', async () => {
    const stack = createUserAccountStack();
    await registerVerifiedBuyer(stack, 'taken@example.com');
    const buyer = await registerVerifiedBuyer(stack, 'me@example.com');
    await expect(
      stack.users.requestEmailChangeOtp(buyer.user.id, 'taken@example.com'),
    ).rejects.toMatchObject({ response: { code: 'EMAIL_IN_USE' } });
  });

  it('password change requires current password', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'pw@example.com', 'password123');
    await expect(
      stack.users.changePassword(buyer.user.id, 'wrong-current', 'newpassword1'),
    ).rejects.toMatchObject({ response: { code: 'INVALID_PASSWORD' } });
    await stack.users.changePassword(buyer.user.id, 'password123', 'newpassword1');
    const session = await stack.auth.signIn({ email: 'pw@example.com', password: 'newpassword1' });
    expect(session.accessToken).toBeTruthy();
  });
});
