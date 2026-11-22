import * as fs from 'fs';
import * as path from 'path';

/**
 * INV2 (structural): the dividend module is preview/report only. It must not
 * import wallet / commission / order code, and the only tables it ever writes
 * are its own (dividend_rates, dividend_slot_entries).
 *
 * C5 (automatic credit) is the one deliberate exception: the settlement files may use the wallet LEDGER SERVICE
 * (WalletLedgerService.credit, never the wallet entities or tables) and the wallet notifier, nothing else from wallet, and still
 * no commission or order code. Everything they write directly is a dividend_ table; the wallet is only reached through the ledger.
 */
const SETTLEMENT_FILE = /^(entities\/|dto\/)?(dividend-settlement|admin-dividend-settlement|dividend-credits|dividend-auto-credit)/;
const SETTLEMENT_WALLET_IMPORTS = new Set([
  '../wallet/wallet-ledger.service',
  '../wallet/wallet-notify.service',
  '../wallet/wallet.module', // the settlement MODULE imports the wallet module to get the ledger service
  '../../common/constants/wallet.constants', // the DIVIDEND reason
]);
/** pure helpers (cents -> decimal text), no order data */
const SETTLEMENT_PURE_IMPORTS = new Set(['../orders/refund-cases/refund-case-money']);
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
      if (!(SETTLEMENT_FILE.test(_f) && SETTLEMENT_WALLET_IMPORTS.has(i))) expect(i).not.toMatch(/wallet/i);
      expect(i).not.toMatch(/commission-ledger|commission\.service|referral|monthly-commission|quarterly-global/);
      if (!(SETTLEMENT_FILE.test(_f) && SETTLEMENT_PURE_IMPORTS.has(i))) {
        expect(i).not.toMatch(/modules\/orders|\.\.\/orders/);
        expect(i).not.toMatch(/\/order[a-z-]*\.(service|repository)/);
      }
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
      // a hash is not an ORM write: `createHash('sha256').update(...)` (C5 snapshot hash)
      const code = text.replace(/createHash\('sha256'\)\.update\(/g, '');
      expect({ f, hits: code.match(/\.(save|insert|update|delete|remove|softDelete)\(/g) ?? [] }).toEqual({ f, hits: [] });
    }
  });

  it('C5: the settlement files reach the wallet only through the ledger service, and no other dividend file may', () => {
    const using = sources.filter((s) => /wallet-ledger\.service/.test(s.text)).map((s) => s.f);
    expect(using).toEqual(['dividend-settlement.service.ts']);
    for (const { f, text } of sources) {
      if (!SETTLEMENT_FILE.test(f)) continue;
      expect({ f, wallet: /FROM\s+wallets?\b|INSERT\s+INTO\s+wallet|UPDATE\s+wallet|wallet\.entity/i.test(text.replace(/SELECT id FROM wallets WHERE user_id = \$1 FOR UPDATE/, '')) }).toEqual({ f, wallet: false });
    }
  });
});
