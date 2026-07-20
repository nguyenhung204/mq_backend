import {
  createUserAccountStack,
  registerVerifiedBuyer,
} from '../../helpers/user-account.stack';

describe('UsersService admin (US3)', () => {
  it('lock sets LOCKED, bumps sessionVersion, revokes refresh, queues email', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'lockme@example.com');
    const beforeVersion = stack.authRepo.findUserById(buyer.user.id)!.sessionVersion;
    const locked = await stack.users.lockUser('admin-1', buyer.user.id);
    expect(locked.status).toBe('LOCKED');
    expect(locked.sessionVersion).toBe(beforeVersion + 1);
    await expect(stack.sessions.verifyAccess(buyer.accessToken)).rejects.toThrow();
    expect(stack.mail.listJobs().some((j) => j.type === 'ACCOUNT_LOCKED')).toBe(true);
    expect(stack.store.events.some((e) => e.name === 'user.locked')).toBe(true);
  });

  it('unlock restores ACTIVE and queues email', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'unlock@example.com');
    await stack.users.lockUser('admin-1', buyer.user.id);
    const unlocked = await stack.users.unlockUser('admin-1', buyer.user.id);
    expect(unlocked.status).toBe('ACTIVE');
    expect(stack.mail.listJobs().some((j) => j.type === 'ACCOUNT_UNLOCKED')).toBe(true);
  });

  it('soft delete marks DELETED, frees email, keeps row', async () => {
    const stack = createUserAccountStack();
    const buyer = await registerVerifiedBuyer(stack, 'delete@example.com');
    await stack.users.deleteUser('admin-1', buyer.user.id);
    expect(stack.authRepo.findUserByEmail('delete@example.com')).toBeNull();
    const row = stack.authRepo.findUserById(buyer.user.id);
    expect(row?.status).toBe('DELETED');
    expect(stack.mail.listJobs().some((j) => j.type === 'ACCOUNT_DELETED')).toBe(true);
    await expect(stack.sessions.verifyAccess(buyer.accessToken)).rejects.toThrow();
    // email reusable for a new account
    const again = await registerVerifiedBuyer(stack, 'delete@example.com');
    expect(again.user.email).toBe('delete@example.com');
    expect(again.user.id).not.toBe(buyer.user.id);
  });
});
