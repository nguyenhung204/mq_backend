import * as fs from 'fs';
import * as path from 'path';

/**
 * C4 round 4: deleting an unclaimed sub-account must not send anything to the stranger's mailbox. `ACCOUNT_DELETED` through the
 * notification center is in-app only (no e-mail channel exists in the center or its catalog): checked here so that adding a mail channel
 * later forces a decision for pending accounts.
 */
describe('notification center has no e-mail channel', () => {
  const dir = __dirname;
  const sources = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && /center|catalog/.test(f))
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));

  it('the center and the catalog never reference the mail service or a mail template', () => {
    expect(sources.length).toBeGreaterThanOrEqual(2);
    for (const src of sources) {
      expect(src).not.toMatch(/MailService|mailService|MailTemplate|'ACCOUNT_DELETED',\s*to:/);
    }
  });
});
