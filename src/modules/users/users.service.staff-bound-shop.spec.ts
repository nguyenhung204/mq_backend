import { UserRole } from '../../common/constants/user-role';
import { ForbiddenActionException } from '../../common/errors/domain.exceptions';
import { UsersService } from './users.service';

/** N1: UsersService.resolveStaffBoundShopId, the single source of "which shop is this staff account confined to". */
describe('UsersService.resolveStaffBoundShopId', () => {
  const SHOP = '11111111-1111-4111-8111-111111111111';
  const findById = jest.fn();
  const service = new UsersService({ findById } as never);

  beforeEach(() => findById.mockReset());

  it('ADMIN with a shop id is platform-wide (null) and the user is never even looked up', async () => {
    findById.mockResolvedValue({ id: 'u', shopId: SHOP });
    await expect(service.resolveStaffBoundShopId('u', [UserRole.ADMIN])).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });

  it('SUPER_ADMIN with a shop id is platform-wide (null)', async () => {
    findById.mockResolvedValue({ id: 'u', shopId: SHOP });
    await expect(service.resolveStaffBoundShopId('u', [UserRole.SUPER_ADMIN])).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });

  it.each([UserRole.WAREHOUSE, UserRole.CS, UserRole.ACCOUNTANT])('%s attached to a shop is bound to that shop', async (role) => {
    findById.mockResolvedValue({ id: 'u', shopId: SHOP });
    await expect(service.resolveStaffBoundShopId('u', [role])).resolves.toBe(SHOP);
    expect(findById).toHaveBeenCalledWith('u');
  });

  it.each([UserRole.WAREHOUSE, UserRole.CS, UserRole.ACCOUNTANT])('platform %s (shop_id null) is platform-wide', async (role) => {
    findById.mockResolvedValue({ id: 'u', shopId: null });
    await expect(service.resolveStaffBoundShopId('u', [role])).resolves.toBeNull();
  });

  it('dual role SELLER + CS attached to a shop is bound to it', async () => {
    findById.mockResolvedValue({ id: 'u', shopId: SHOP });
    await expect(service.resolveStaffBoundShopId('u', [UserRole.SELLER, UserRole.CS])).resolves.toBe(SHOP);
  });

  it('dual role ADMIN + CS with a shop id: ADMIN wins (platform-wide)', async () => {
    findById.mockResolvedValue({ id: 'u', shopId: SHOP });
    await expect(service.resolveStaffBoundShopId('u', [UserRole.CS, UserRole.ADMIN])).resolves.toBeNull();
  });

  it('an actor that does not exist fails closed: Forbidden, not "no limit"', async () => {
    findById.mockResolvedValue(null);
    await expect(service.resolveStaffBoundShopId('ghost', [UserRole.CS])).rejects.toBeInstanceOf(ForbiddenActionException);
  });

  it('a database error is not swallowed into "no limit"', async () => {
    findById.mockRejectedValue(new Error('db down'));
    await expect(service.resolveStaffBoundShopId('u', [UserRole.ACCOUNTANT])).rejects.toThrow('db down');
  });
});
