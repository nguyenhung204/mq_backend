import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { RbacService } from '../../common/rbac/rbac.service';
import { AdminUsersService } from './admin-users.service';

/** C4 round 3: deleting an unclaimed sub-account must not mail "your account was deleted" to a stranger, and must carry the e-mail on the delete event. */
describe('AdminUsersService.deleteUser of an unclaimed sub-account', () => {
  const build = (status: UserStatus) => {
    const users = {
      findByIdOrFail: jest.fn(async () => ({ id: 'u1', email: 'stranger@x.io', status, roles: [UserRole.BUYER] })),
      softDelete: jest.fn(async () => ({})),
    };
    const mail = { send: jest.fn(async () => undefined) };
    const events = { emit: jest.fn() };
    const svc = new AdminUsersService(
      users as never, { revokeAllUserRefreshTokens: jest.fn() } as never, mail as never,
      { dispatch: jest.fn() } as never, events as never, { info: jest.fn() } as never, new RbacService(),
      {} as never, {} as never, {} as never, {} as never, {} as never,
    );
    return { svc, mail, events };
  };

  it('PENDING_ACTIVATION: no ACCOUNT_DELETED mail, the event still carries the e-mail (the claim code is dropped with it)', async () => {
    const { svc, mail, events } = build(UserStatus.PENDING_ACTIVATION);
    await svc.deleteUser('admin-1', [UserRole.ADMIN], 'u1');
    expect(mail.send).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith('user.deleted', expect.objectContaining({ userId: 'u1', email: 'stranger@x.io' }));
  });

  it('an ordinary account still gets the notice', async () => {
    const { svc, mail } = build(UserStatus.ACTIVE);
    await svc.deleteUser('admin-1', [UserRole.ADMIN], 'u1');
    expect(mail.send).toHaveBeenCalledWith(expect.objectContaining({ template: 'ACCOUNT_DELETED', to: 'stranger@x.io' }));
  });
});
