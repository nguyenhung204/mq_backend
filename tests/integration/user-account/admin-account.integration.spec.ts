import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

/** quickstart V3 — admin lock/unlock/delete */
describe('integration/user-account admin-account (V3)', () => {
  it('LOCK → sessions dead; UNLOCK → ACTIVE; DELETE → soft DELETED, email reusable; mail async', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'v3@example.com');

    const locked = await stack.users.lockUser('admin', buyer.user.id);
    expect(locked.status).toBe('LOCKED');
    await expect(stack.sessions.verifyAccess(buyer.accessToken)).rejects.toThrow();
    expect(stack.mail.listJobs().find((j) => j.type === 'ACCOUNT_LOCKED')).toBeTruthy();

    const unlocked = await stack.users.unlockUser('admin', buyer.user.id);
    expect(unlocked.status).toBe('ACTIVE');

    await stack.users.deleteUser('admin', buyer.user.id);
    expect(stack.authRepo.findUserById(buyer.user.id)?.status).toBe('DELETED');
    expect(stack.authRepo.findUserByEmail('v3@example.com')).toBeNull();

    const reused = await registerVerifiedBuyer(stack, 'v3@example.com');
    expect(reused.user.email).toBe('v3@example.com');
    expect(reused.user.id).not.toBe(buyer.user.id);
  });
});
