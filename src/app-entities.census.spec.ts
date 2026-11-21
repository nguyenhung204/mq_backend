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

describe('application DataSource entity list', () => {
  const app = fs.readFileSync(path.join(SRC, 'app.module.ts'), 'utf8');
  const block = app.slice(app.indexOf('entities: ['), app.indexOf('],', app.indexOf('entities: [')));
  const registered = new Set([...block.matchAll(/\b([A-Z][A-Za-z0-9]+)\b/g)].map((m) => m[1]));

  it('contains every entity that a module registers with TypeOrmModule.forFeature', () => {
    const missing: string[] = [];
    for (const f of files(SRC)) {
      const text = fs.readFileSync(f, 'utf8');
      for (const m of text.matchAll(/forFeature\(\s*\[([^\]]*)\]/g)) {
        for (const name of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
          if (!registered.has(name)) missing.push(`${name} (${path.relative(SRC, f)})`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
