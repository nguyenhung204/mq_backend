import * as fs from 'fs';
import * as path from 'path';

/**
 * C4 census: every place that writes `users.status = DELETED` must keep the sub-account counter right (refuse an owner with
 * live sub-accounts, give the slot back, same transaction). The three writers found are listed with what they do; a NEW file
 * that writes DELETED fails here until someone decides how it treats sub-accounts.
 */
const SRC = path.join(__dirname, '..', '..');
const WRITE =
  /(status\s*=\s*UserStatus\.DELETED|,\s*UserStatus\.DELETED\s*\]|SET\s+status\s*=\s*'DELETED'|(?:update|set)\([^)]*status:\s*UserStatus\.DELETED)/;

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'testing') continue;
      files(p, out);
    } else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

describe('writers of users.status = DELETED (C4 census)', () => {
  const found = files(SRC)
    .filter((f) => WRITE.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(SRC, f))
    .sort();

  it('are exactly the reviewed three', () => {
    expect(found).toEqual([
      // UsersRepository.softDelete: row lock, 409 SUB_ACCOUNT_HAS_CHILDREN, conditional transition, owner counter -1 (admin delete, staff delete)
      'modules/users/users.repository.ts',
      // DsarService.execute: user row locked FOR UPDATE, 409 when sub_account_count > 0, counter -1 in the same transaction
      'modules/users/dsar.service.ts',
      // staff-dual-control rejectPendingRoles: only a NEVER-ACTIVATED account (empty roles): it cannot own sub-accounts (they are
      // created under ACTIVE customer accounts) and it is not a sub-account (a sub-account starts with the BUYER role)
      'modules/users/staff-dual-control.ts',
    ].sort());
  });

  it('the first two really touch the counter (source check, the behaviour is in the DB specs)', () => {
    const repo = fs.readFileSync(path.join(SRC, 'modules/users/users.repository.ts'), 'utf8');
    const dsar = fs.readFileSync(path.join(SRC, 'modules/users/dsar.service.ts'), 'utf8');
    for (const src of [repo, dsar]) {
      expect(src).toContain('releaseSubAccountSlot');
      expect(src).toContain('SubAccountHasChildrenException');
    }
  });
});
