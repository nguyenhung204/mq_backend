import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

/** quickstart V2 — sign-in status rules */
describe('integration/user-account sign-in (V2)', () => {
  it('ACTIVE → tokens; wrong password → 401; LOCKED → 403; deleted → 401', async () => {
    const stack = createUserAccountStack();
    await registerVerifiedBuyer(stack, 'v2@example.com', 'password123');

    const ok = await stack.auth.signIn({ email: 'v2@example.com', password: 'password123' });
    expect(ok.accessToken).toBeTruthy();

    await expect(
      stack.auth.signIn({ email: 'v2@example.com', password: 'nope' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });

    const user = stack.authRepo.findUserByEmail('v2@example.com')!;
    await stack.users.lockUser('admin', user.id);
    await expect(
      stack.auth.signIn({ email: 'v2@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'ACCOUNT_LOCKED' } });

    await stack.users.unlockUser('admin', user.id);
    await stack.users.deleteUser('admin', user.id);
    await expect(
      stack.auth.signIn({ email: 'v2@example.com', password: 'password123' }),
    ).rejects.toMatchObject({ response: { code: 'INVALID_CREDENTIALS' } });
  });
});
