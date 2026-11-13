import { UserRole } from '../constants/user-role';
import { ForbiddenActionException } from '../errors/domain.exceptions';
import { assertMakerChecker } from './maker-checker';

describe('assertMakerChecker', () => {
  it('allows a different approver and reports selfApproved=false', () => {
    expect(
      assertMakerChecker({ id: 'b', roles: [UserRole.ACCOUNTANT] }, 'a'),
    ).toEqual({ selfApproved: false });
  });

  it.each([UserRole.ACCOUNTANT, UserRole.ADMIN])(
    'rejects %s approving their own item',
    (role) => {
      expect(() => assertMakerChecker({ id: 'a', roles: [role] }, 'a')).toThrow(
        ForbiddenActionException,
      );
    },
  );

  it('allows SUPER_ADMIN own item and flags selfApproved=true', () => {
    expect(
      assertMakerChecker({ id: 'a', roles: [UserRole.SUPER_ADMIN] }, 'a'),
    ).toEqual({ selfApproved: true });
  });

  it('a mixed ADMIN+SUPER_ADMIN account counts as SUPER_ADMIN', () => {
    expect(
      assertMakerChecker(
        { id: 'a', roles: [UserRole.ADMIN, UserRole.SUPER_ADMIN] },
        'a',
      ).selfApproved,
    ).toBe(true);
  });

  it('missing maker id never blocks', () => {
    expect(
      assertMakerChecker({ id: 'a', roles: [UserRole.ADMIN] }, null),
    ).toEqual({ selfApproved: false });
  });
});
