import * as fs from 'fs';
import * as path from 'path';

/**
 * C3a INV-G8 census: the places in the application that CREATE an order row. A new one fails this test until it is
 * listed on purpose (and sets region_code: the column is NOT NULL with no default, and InsertOrderData requires it).
 */
const SRC = path.join(__dirname, '..', '..');

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === 'testing' || e.name === 'node_modules') continue;
      files(p, out);
    } else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

const PATTERNS: Array<[string, RegExp]> = [
  ['repo insert/create of Order', /Order\)\s*\.\s*(insert|create)\s*\(/],
  ['manager insert/create of Order', /\.(insert|create)\(\s*Order\s*[,)]/],
  ['new Order', /new Order\s*\(/],
  ['raw INSERT INTO orders', /INSERT\s+INTO\s+"?orders"?\b/i],
  ['OrderRepository.insert call', /\b(orderRepo|ordersRepo|orders|orderRepository)\s*\.\s*insert\s*\(/],
  ['ordersRepo.create(', /\b(orderRepo|ordersRepo)\s*\.\s*create\s*\(/],
  ['orders.create(', /\borders\s*\.\s*create\s*\(/],
  ['InsertOrderData (the typed insert)', /InsertOrderData/],
];

describe('order creation paths (C3a INV-G8)', () => {
  const found = new Map<string, string[]>();
  beforeAll(() => {
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8');
      for (const [label, re] of PATTERNS) {
        if (re.test(text)) {
          const rel = path.relative(SRC, f);
          found.set(rel, [...(found.get(rel) ?? []), label]);
        }
      }
    }
  });

  it('exactly these files create orders: the repository insert, its one caller (checkout, buyer and admin-on-behalf) and the demo seeds', () => {
    expect([...found.keys()].sort()).toEqual(
      [
        'database/seed-demo.ts',
        'database/seed-ucase-commission.ts',
        'database/seeding/dividend-q3-demo.ts',
        'modules/orders/checkout/checkout.service.ts',
        'modules/orders/shared/order.repository.ts',
      ].sort(),
    );
  });

  it('every creating file names regionCode where it creates', () => {
    for (const rel of found.keys()) {
      const text = fs.readFileSync(path.join(SRC, rel), 'utf8');
      expect(`${rel}: ${/regionCode/.test(text)}`).toBe(`${rel}: true`);
    }
  });

  it('the repository insert takes a REQUIRED regionCode and passes it to the row', () => {
    const text = fs.readFileSync(
      path.join(SRC, 'modules/orders/shared/order.repository.ts'),
      'utf8',
    );
    expect(text).toMatch(/\n\s+regionCode: string;/);
    expect(text).toMatch(/regionCode: data\.regionCode,/);
  });
});
