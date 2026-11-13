import * as fs from 'fs';
import * as path from 'path';

/** R51: the production build must not ship specs or test helpers. */
describe('nest-cli.json swc ignore globs', () => {
  const cfg = JSON.parse(
    fs.readFileSync(path.join(__dirname, '..', 'nest-cli.json'), 'utf8'),
  );
  const ignore: string[] = cfg.compilerOptions?.builder?.options?.ignore ?? [];

  it('keeps ignoring test helpers and spec files', () => {
    expect(cfg.compilerOptions.builder.type).toBe('swc');
    expect(ignore).toEqual(
      expect.arrayContaining(['src/common/testing/**', 'src/**/*.spec.ts']),
    );
  });

  it('CI runs check:dist after the build', () => {
    const ci = fs.readFileSync(
      path.join(__dirname, '..', '.github', 'workflows', 'ci.yml'),
      'utf8',
    );
    expect(ci.indexOf('pnpm build')).toBeGreaterThan(-1);
    expect(ci.indexOf('pnpm check:dist')).toBeGreaterThan(ci.indexOf('pnpm build'));
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
    );
    expect(pkg.scripts['check:dist']).toBe('node scripts/check-dist.js');
  });
});
