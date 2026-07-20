import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

describe('AuthService sign-in (US2)', () => {
  it('ACTIVE buyer signs in and receives tokens', async () => {
    const stack = createUserAccountStack();
    await registerVerifiedBuyer(stack, 'active@example.com', 'password123');
    const session = await stack.auth.signIn({
      email: 'active@example.com',
      password: 'password123',
    });
    expect(session.accessToken).toBeTruthy();
    expect(session.user.status).toBe('ACTIVE');
  });

  it('wrong password returns generic 401', async () => {
    const stack = createUserAccountStack();
    await registerVerifiedBuyer(stack, 'wrong@example.com');
    await expect(
      stack.auth.signIn({ email: 'wrong@example.com', password: 'bad-password' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
  });

  it('LOCKED account returns 403', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'locked@example.com');
    await stack.users.lockUser('admin-1', buyer.user.id);
    await expect(
      stack.auth.signIn({ email: 'locked@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'ACCOUNT_LOCKED' } });
  });

  it('deleted account returns generic 401', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'gone@example.com');
    await stack.users.deleteUser('admin-1', buyer.user.id);
    await expect(
      stack.auth.signIn({ email: 'gone@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
  });

  it('refresh rotates token; old refresh rejected', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'refresh@example.com');
    const next = await stack.auth.refresh(buyer.refreshToken);
    expect(next.accessToken).toBeTruthy();
    await expect(stack.auth.refresh(buyer.refreshToken)).rejects.toMatchObject({
      response: { code: 'TOKEN_INVALID' },
    });
  });
});
