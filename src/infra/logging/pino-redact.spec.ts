import pino from 'pino';
import { LOG_REDACT_OPTIONS, buildPinoParams } from './pino-logger.config';

function logged(obj: object): string {
  const lines: string[] = [];
  const logger = pino(
    { redact: LOG_REDACT_OPTIONS },
    { write: (s: string) => void lines.push(s) },
  );
  logger.info(obj, 'm');
  return lines.join('');
}

const NUM = '9704123412341234';

describe('pino redaction of bank data (S4, F16)', () => {
  it.each([
    ['top-level accountNumber', { accountNumber: NUM }],
    ['top-level bankInfo', { bankInfo: { accountNumber: NUM, bankName: 'VCB' } }],
    ['one level (payout.bankInfo)', { payout: { bankInfo: { accountNumber: NUM } } }],
    ['one level (shop.accountNumber)', { shop: { accountNumber: NUM } }],
    ['two levels (a.b.bankInfo)', { payout: { shop: { bankInfo: { accountNumber: NUM } } } }],
    ['audit meta', { meta: { bankInfo: { accountNumber: NUM } } }],
    ['audit before', { before: { bankInfo: { accountNumber: NUM } } }],
    ['audit after', { after: { bankInfo: { accountNumber: NUM } } }],
  ])('%s never reaches the log line', (_n, obj) => {
    const line = logged(obj);
    expect(line).not.toContain(NUM);
    expect(line).toContain('[Redacted]');
  });

  it('the existing credentials stay redacted', () => {
    const line = logged({ password: 'hunter2', req: { headers: { authorization: 'Bearer abc' } } });
    expect(line).not.toContain('hunter2');
    expect(line).not.toContain('Bearer abc');
  });

  it('documents the limit: three wildcard levels are NOT covered', () => {
    expect(logged({ a: { b: { c: { accountNumber: NUM } } } })).toContain(NUM);
  });

  it('B96: the HTTP logger the app actually uses carries the redaction', () => {
    const params = buildPinoParams({ get: (k: string) => (k === 'nodeEnv' ? 'production' : undefined) } as never);
    const redact = (params.pinoHttp as { redact?: { paths: string[]; censor: string } }).redact;
    expect(redact).toBe(LOG_REDACT_OPTIONS);
    expect(redact!.paths).toEqual(expect.arrayContaining(['accountNumber', 'bankInfo', '*.bankInfo', 'req.headers.authorization']));
    expect(redact!.censor).toBe('[Redacted]');
  });
});
