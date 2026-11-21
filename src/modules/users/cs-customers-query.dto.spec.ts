import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AdminListUsersQueryDto } from './dto/admin-list-users-query.dto';
import { CsSearchCustomersQueryDto } from './dto/cs-customers-query.dto';

/** Status filters of the admin and CS customer lists (C4 adds PENDING_ACTIVATION; an unknown value is a 400, not silently ignored). */
describe.each([
  ['AdminListUsersQueryDto', AdminListUsersQueryDto],
  ['CsSearchCustomersQueryDto', CsSearchCustomersQueryDto],
])('%s status filter', (_n, Dto) => {
  const errs = (status: unknown) => validateSync(plainToInstance(Dto as never, { status }) as object);
  it.each(['ACTIVE', 'LOCKED', 'PENDING_ACTIVATION'])('accepts %s', (s) => expect(errs(s)).toEqual([]));
  it.each(['SUSPENDED', 'DELETED', 'PENDING', 'active', '', 5])('refuses %p', (s) => expect(errs(s).length).toBeGreaterThan(0));
  it('no status is fine', () => expect(validateSync(plainToInstance(Dto as never, {}) as object)).toEqual([]));
});
