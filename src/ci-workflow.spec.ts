import * as fs from 'fs';
import * as path from 'path';

/** F-R2-7: pins the properties of ci.yml that the DB-gated specs and supply-chain rules rely on. */
describe('.github/workflows/ci.yml', () => {
  const raw = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'), 'utf8');
  // comments cannot satisfy a check
  const yml = raw.replace(/(^|\s)#.*$/gm, '$1');

  it('has a postgres service pinned by digest with a health check', () => {
    expect(yml).toMatch(/^ {4}services:\s*\n {6}postgres:/m);
    expect(yml).toMatch(/image:\s*postgres:16-alpine@sha256:[0-9a-f]{64}\b/);
    expect(yml).toMatch(/--health-cmd "pg_isready -U postgres"/);
    expect(yml).toMatch(/5432:5432/);
  });

  it('sets TEST_DB_URL on the jest step, pointing at that service', () => {
    const step = yml.slice(yml.indexOf('- name: Unit tests'));
    expect(step).toMatch(/TEST_DB_URL:\s*postgres:\/\/postgres:ci@localhost:5432\/mq_test/);
    expect(step).toMatch(/run:\s*pnpm jest --ci/);
    expect(yml).toMatch(/POSTGRES_DB:\s*mq_test/);
    expect(yml).toMatch(/POSTGRES_PASSWORD:\s*ci\b/);
  });

  it('every action is pinned by a 40-hex commit SHA', () => {
    const uses = [...yml.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThanOrEqual(3);
    for (const u of uses) expect(u).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it('permissions are contents: read at the top level', () => {
    expect(yml).toMatch(/^permissions:\s*\n {2}contents: read\s*$/m);
    expect(yml).not.toMatch(/contents:\s*write/);
  });

  it('runs lint:ci (never the fixing lint), build, check:dist and the tests in order', () => {
    const idx = ['pnpm lint:ci', 'pnpm build', 'pnpm check:dist', 'pnpm jest --ci'].map((s) => yml.indexOf(s));
    expect(idx.every((i) => i > -1)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    expect(yml).not.toMatch(/run:\s*pnpm lint\s*$/m);
  });
});
