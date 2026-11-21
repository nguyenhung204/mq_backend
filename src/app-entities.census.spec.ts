import * as fs from 'fs';
import * as path from 'path';

/**
 * Pre-existing bug found by the C4 adversarial round 2: `GET /admin/orders/fulfillment-complaints` answered 500 because
 * OrderFulfillmentComplaint was registered with `TypeOrmModule.forFeature(...)` but missing from the explicit `entities` list of
 * the application DataSource ("No metadata for OrderFulfillmentComplaint was found"). Census: every entity a module registers
 * with forFeature must be in that list.
 */
const SRC = __dirname;

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (p.endsWith('.module.ts')) out.push(p);
  }
  return out;
}

const strip = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('application DataSource entity list', () => {
  const app = strip(fs.readFileSync(path.join(SRC, 'app.module.ts'), 'utf8'));
  const start = app.indexOf('entities: [');
  const block = app.slice(start, app.indexOf('],', start));
  const registered = new Set([...block.matchAll(/\b([A-Z][A-Za-z0-9]+)\b/g)].map((m) => m[1]));

  /** every identifier inside every `forFeature([ ... ])` / `forFeature([ ... ], 'connection')`, comments stripped, multi-line arrays included */
  const forFeatureNames = (): Map<string, string> => {
    const found = new Map<string, string>();
    for (const f of files(SRC)) {
      const text = strip(fs.readFileSync(f, 'utf8'));
      for (const m of text.matchAll(/forFeature\(\s*\[([\s\S]*?)\]/g)) {
        for (const name of m[1].split(',').map((x) => x.trim()).filter((x) => /^[A-Z][A-Za-z0-9]*$/.test(x))) {
          found.set(name, path.relative(SRC, f));
        }
      }
    }
    return found;
  };

  it('parses the DataSource list and the modules (an empty parse must not pass)', () => {
    expect(registered.size).toBeGreaterThan(50);
    expect(registered.has('User')).toBe(true);
    const names = forFeatureNames();
    expect(names.size).toBeGreaterThan(30);
    expect(names.has('User')).toBe(true);
    expect(names.has('OrderFulfillmentComplaint')).toBe(true);
  });

  it('contains every entity that a module registers with TypeOrmModule.forFeature', () => {
    const missing = [...forFeatureNames()].filter(([name]) => !registered.has(name)).map(([name, f]) => `${name} (${f})`);
    expect(missing).toEqual([]);
  });

  it('the comment stripper does not eat code (a commented-out entity does not count as registered)', () => {
    expect(strip("a // User,\nb")).toBe('a \nb');
    expect(strip("x /* Order, */ y")).toBe('x  y');
    expect(strip("url: 'http://x' // c")).toContain("http://x");
  });
});
