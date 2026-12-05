import { UserRole } from '../../common/constants/user-role';
import { RbacService } from '../../common/rbac/rbac.service';
import { AdminUsersService } from './admin-users.service';

describe('AdminUsersService.listUsers wallet balance (MQ-04)', () => {
  it('returns each member balance, negative included; no wallet = 0.00', async () => {
    const users = {
      listCustomers: jest.fn(async () => ({
        items: [{ id: 'u1' }, { id: 'u2' }],
        total: 2,
        page: 1,
        pageSize: 10,
      })),
      toProfile: (u: { id: string }) => ({ id: u.id }),
    };
    const wallets = {
      find: jest.fn(async () => [{ userId: 'u1', availableBalance: '-70.00' }]),
    };
    const svc = new AdminUsersService(
      users as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      new RbacService(),
      {} as never,
      {} as never,
      {} as never,
      wallets as never,
      {} as never,
    );
    const res = await svc.listUsers({
      actorRoles: [UserRole.SUPER_ADMIN],
      page: 1,
      pageSize: 10,
    });
    expect(res.data.items).toEqual([
      { id: 'u1', walletAvailableBalance: '-70.00' },
      { id: 'u2', walletAvailableBalance: '0.00' },
    ]);
    expect(users.listCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ includeStaff: undefined }));
    await svc.listUsers({ actorRoles: [UserRole.ACCOUNTANT], includeStaff: true, page: 1, pageSize: 10 });
    expect(users.listCustomers).toHaveBeenLastCalledWith(expect.objectContaining({ includeStaff: true }));
  });
});
