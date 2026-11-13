import { createCipheriv, randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { FinanceCryptoService } from '../../modules/finance/shared/finance-crypto.service';
import {
  BankInfoCipher,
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

  it('unconfigured: plaintext outside production, hard failure in production', () => {
    BankInfoCipher.configure(null);
    process.env.NODE_ENV = 'test';
    expect(bankInfoTransformer.to(info)).toEqual(info);
    process.env.NODE_ENV = 'production';
    expect(() => bankInfoTransformer.to(info)).toThrow(/not configured/);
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
});
