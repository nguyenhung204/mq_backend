import * as fs from 'fs';
import * as path from 'path';

/**
 * INV2 (structural): the dividend module is preview/report only. It must not
 * import wallet / commission / order code, and the only tables it ever writes
 * are its own (dividend_rates, dividend_slot_entries).
 */
const dir = __dirname;
const sources = fs
  .readdirSync(dir, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
  .map((f) => ({ f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));

describe('dividend module is read-only towards money (INV2)', () => {
  it('has source files to check', () => {
    expect(sources.length).toBeGreaterThan(8);
  });

  it.each(sources.map((s) => [s.f, s.text] as const))('%s imports no wallet / ledger / commission / order code', (_f, text) => {
    const imports = [...text.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    for (const i of imports) {
      expect(i).not.toMatch(/wallet/i);
      expect(i).not.toMatch(/commission-ledger|commission\.service|referral|monthly-commission|quarterly-global/);
      expect(i).not.toMatch(/modules\/orders|\.\.\/orders/);
      expect(i).not.toMatch(/\/order[a-z-]*\.(service|repository)/);
    }
  });

  it('every INSERT / UPDATE / DELETE statement targets a dividend_ table', () => {
    const writes: string[] = [];
    for (const { text } of sources) {
      for (const m of text.matchAll(/\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?([a-z_]+)"?/gi)) {
        // prose in comments says "update"/"delete" too: only SQL followed by a table token counts
        if (/^(the|a|an|to|it|of)$/i.test(m[1])) continue;
        writes.push(m[1]);
      }
    }
    expect(writes.length).toBeGreaterThan(0);
    for (const t of writes) expect(t).toMatch(/^dividend_/);
  });

  it('never calls an ORM save/insert/update/delete on a non-dividend entity', () => {
    for (const { f, text } of sources) {
      expect({ f, hits: text.match(/\.(save|insert|update|delete|remove|softDelete)\(/g) ?? [] }).toEqual({ f, hits: [] });
    }
  });
});
