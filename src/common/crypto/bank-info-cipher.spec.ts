import { createCipheriv, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { FinanceCryptoService } from '../../modules/finance/shared/finance-crypto.service';
import {
  BankInfoCipher,
  BankInfoDecryptError,
  createBankInfoTransformer,
  keyIdOf,
  bankInfoTransformer,
  maskAccountNumber,
} from './bank-info-cipher';

const KEY = '11'.repeat(32);
const info = { bankName: 'VCB', accountNumber: '9704123412341234', accountName: 'A B' };

describe('BankInfoCipher (S4)', () => {
  const prevEnv = process.env.NODE_ENV;
  beforeEach(() => {
    new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
  });
  afterEach(() => {
    BankInfoCipher.configure(null);
    process.env.NODE_ENV = prevEnv;
  });

  it('FinanceCryptoService wires itself as the cipher', () => {
    expect(BankInfoCipher.isEnvelope(bankInfoTransformer.to(info))).toBe(true);
  });

  it('new writes are encrypted: the account number never appears in the stored value', () => {
    const stored = bankInfoTransformer.to(info);
    const json = JSON.stringify(stored);
    expect(json).not.toContain('9704123412341234');
    expect(json).not.toContain('VCB');
    expect(stored).toMatchObject({ __enc: 'v1' });
  });

  it('round-trips and uses a fresh IV each time', () => {
    const a = bankInfoTransformer.to(info);
    const b = bankInfoTransformer.to(info);
    expect(JSON.stringify(a)).not.toEqual(JSON.stringify(b));
    expect(bankInfoTransformer.from(a)).toEqual(info);
    expect(bankInfoTransformer.from(b)).toEqual(info);
  });

  it('reads legacy plaintext rows unchanged (no backfill)', () => {
    expect(bankInfoTransformer.from(info)).toEqual(info);
    expect(bankInfoTransformer.from({ ...info, qrUrl: null })).toEqual({ ...info, qrUrl: null });
  });

  it('keeps null and undefined as they are, and does not double-encrypt', () => {
    expect(bankInfoTransformer.to(null)).toBeNull();
    expect(bankInfoTransformer.to(undefined)).toBeUndefined();
    expect(bankInfoTransformer.from(null)).toBeNull();
    const once = bankInfoTransformer.to(info);
    expect(bankInfoTransformer.to(once)).toBe(once);
  });

  it('rejects a tampered envelope instead of returning garbage', () => {
    const env = bankInfoTransformer.to(info) as { __enc: string; data: string };
    const [iv, tag, data] = env.data.split('.');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 0xff;
    expect(() =>
      bankInfoTransformer.from({ ...env, data: [iv, tag, flipped.toString('base64')].join('.') }),
    ).toThrow();
  });

  it('a value encrypted with another key cannot be read', () => {
    const other = randomBytes(32);
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', other, iv);
    const enc = Buffer.concat([c.update(JSON.stringify(info)), c.final()]);
    const data = [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
    expect(() => bankInfoTransformer.from({ __enc: 'v1', data })).toThrow();
  });

  it('B09: opening an envelope with no cipher configured throws, never returns the envelope', () => {
    const env = bankInfoTransformer.to(info);
    BankInfoCipher.configure(null);
    expect(() => bankInfoTransformer.from(env)).toThrow(/not configured/);
  });

  it('unconfigured: plaintext outside production, hard failure in production', () => {
    BankInfoCipher.configure(null);
    process.env.NODE_ENV = 'test';
    expect(bankInfoTransformer.to(info)).toEqual(info);
    process.env.NODE_ENV = 'production';
    expect(() => bankInfoTransformer.to(info)).toThrow(/not configured/);
  });
});

describe('key id, clear errors and startup self-test (S4 round 2)', () => {
  const KEY2 = '22'.repeat(32);
  afterEach(() => BankInfoCipher.configure(null));

  it('new envelopes carry the key id (a hash prefix, never the key)', () => {
    const svc = new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
    const env = bankInfoTransformer.to(info) as { kid?: string };
    expect(env.kid).toBe(keyIdOf(Buffer.from(KEY, 'hex')));
    expect(env.kid).toBe(svc.keyId);
    expect(env.kid).toMatch(/^[0-9a-f]{8}$/);
    expect(JSON.stringify(env)).not.toContain(KEY);
  });

  it('reads envelopes written before the kid existed', () => {
    new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
    const env = { ...(bankInfoTransformer.to(info) as object) } as { kid?: string };
    delete env.kid;
    expect(bankInfoTransformer.from(env)).toEqual(info);
  });

  it('wrong key: the error names the column and both key ids, and leaks no data', () => {
    new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
    const stored = bankInfoTransformer.to(info);
    new FinanceCryptoService({ getOrThrow: () => KEY2 } as unknown as ConfigService);
    const t = createBankInfoTransformer('shops.bank_info');
    let err: Error | undefined;
    try {
      t.from(stored);
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeInstanceOf(BankInfoDecryptError);
    expect(err!.message).toContain('shops.bank_info');
    expect(err!.message).toContain(keyIdOf(Buffer.from(KEY, 'hex')));
    expect(err!.message).toContain(keyIdOf(Buffer.from(KEY2, 'hex')));
    expect(err!.message).not.toContain('9704123412341234');
    expect(err!.message).not.toContain((stored as { data: string }).data);
  });

  it('corrupted value without a kid: generic cause, still names the column', () => {
    new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
    expect(() =>
      createBankInfoTransformer('payout_requests.bank_info').from({ __enc: 'v1', data: 'a.b.c' }),
    ).toThrow(/payout_requests\.bank_info: wrong key or corrupted value/);
  });

  it('N47: constructing FinanceCryptoService runs the self-test exactly once', () => {
    const spy = jest.spyOn(BankInfoCipher, 'selfTest');
    new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it('self-test passes with a good key and fails fast with a clear message otherwise', () => {
    expect(() => new FinanceCryptoService({ getOrThrow: () => KEY } as unknown as ConfigService)).not.toThrow();
    BankInfoCipher.configure({
      encrypt: (p: string) => p,
      decrypt: () => {
        throw new Error('boom');
      },
    });
    expect(() => BankInfoCipher.selfTest()).toThrow(/FINANCE_ENCRYPTION_KEY self-test failed \(BankInfoDecryptError\)/);
    BankInfoCipher.configure({
      encrypt: () => {
        throw Object.assign(new Error('secret-ish detail 9704123412341234'), { code: 'ERR_OSSL_EVP_UNSUPPORTED' });
      },
      decrypt: (p: string) => p,
    });
    let msg = '';
    try {
      BankInfoCipher.selfTest();
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('(Error/ERR_OSSL_EVP_UNSUPPORTED)');
    expect(msg).not.toContain('secret-ish');
    expect(msg).not.toContain('9704');
    BankInfoCipher.configure({ encrypt: (p: string) => p, decrypt: () => '{"selfTest":"other"}' });
    expect(() => BankInfoCipher.selfTest()).toThrow(/self-test failed \(round-trip mismatch\)/);
  });
});

describe('maskAccountNumber', () => {
  it('keeps only the last 4 characters', () => {
    expect(maskAccountNumber('9704123412341234')).toBe('****1234');
    expect(maskAccountNumber('1234 5678')).toBe('****5678');
    expect(maskAccountNumber('123')).toBe('****');
    expect(maskAccountNumber(null)).toBe('****');
    expect(maskAccountNumber('9704123412341234')).not.toContain('9704');
  });

  it('B07: the 4 / 5 character boundary', () => {
    expect(maskAccountNumber('1234')).toBe('****');
    expect(maskAccountNumber('12345')).toBe('****2345');
    expect(maskAccountNumber('123')).toBe('****');
  });

  it('F10: counts code points, never splits a surrogate pair', () => {
    expect(maskAccountNumber('😀😀😀😀😀')).toBe('****😀😀😀😀');
    expect(maskAccountNumber('😀😀😀😀')).toBe('****');
  });
});
