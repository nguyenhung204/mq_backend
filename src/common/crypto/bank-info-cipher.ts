import { createHash } from 'crypto';
import { ValueTransformer } from 'typeorm';

/** The subset of FinanceCryptoService the cipher needs. */
export interface StringCipher {
  encrypt(plain: string): string;
  decrypt(payload: string): string;
  /** Short non-secret id of the key (hash prefix), written into new envelopes. */
  readonly keyId?: string;
}

/**
 * S4: bank_info JSON at rest. A stored value is either
 *   - legacy plaintext: the bank info object itself (rows written before S4), or
 *   - an envelope: { __enc: 'v1', data: <FinanceCryptoService payload> }.
 * Reads accept both; writes always produce the envelope. There is no backfill:
 * a legacy row is re-written encrypted the next time its bank info changes.
 */
export const BANK_INFO_ENVELOPE_VERSION = 'v1';

export interface BankInfoEnvelope {
  __enc: typeof BANK_INFO_ENVELOPE_VERSION;
  data: string;
  /** Optional key id (S4 round 2); envelopes written before it have none. */
  kid?: string;
}

/**
 * Thrown when a stored envelope cannot be opened. Names the column and the
 * key ids only: never the value, the key or the inner crypto message.
 */
export class BankInfoDecryptError extends Error {
  constructor(label: string, detail: string) {
    super(`Cannot decrypt ${label}: ${detail}`);
    this.name = 'BankInfoDecryptError';
  }
}

/** First 8 hex chars of sha256(key): identifies a key without revealing it. */
export function keyIdOf(key: Buffer): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 8);
}

export class BankInfoCipher {
  private static cipher: StringCipher | null = null;

  /** Called once by FinanceCryptoService (key from FINANCE_ENCRYPTION_KEY). */
  static configure(cipher: StringCipher | null): void {
    BankInfoCipher.cipher = cipher;
  }

  static isEnvelope(value: unknown): value is BankInfoEnvelope {
    return (
      typeof value === 'object' &&
      value !== null &&
      (value as { __enc?: unknown }).__enc === BANK_INFO_ENVELOPE_VERSION &&
      typeof (value as { data?: unknown }).data === 'string'
    );
  }

  static seal(value: unknown): unknown {
    if (value === null || value === undefined || BankInfoCipher.isEnvelope(value)) {
      return value;
    }
    if (!BankInfoCipher.cipher) {
      if (process.env.NODE_ENV === 'production') {
        // Never silently fall back to plaintext in production.
        throw new Error('BankInfoCipher is not configured');
      }
      return value;
    }
    const env: BankInfoEnvelope = {
      __enc: BANK_INFO_ENVELOPE_VERSION,
      data: BankInfoCipher.cipher.encrypt(JSON.stringify(value)),
    };
    if (BankInfoCipher.cipher.keyId) env.kid = BankInfoCipher.cipher.keyId;
    return env;
  }

  /** `label` ("shops.bank_info") only makes the error say where it happened. */
  static open(value: unknown, label = 'bank_info'): unknown {
    if (!BankInfoCipher.isEnvelope(value)) {
      return value; // legacy plaintext or null
    }
    const cipher = BankInfoCipher.cipher;
    if (!cipher) {
      throw new BankInfoDecryptError(label, 'the cipher is not configured');
    }
    const current = cipher.keyId;
    try {
      return JSON.parse(cipher.decrypt(value.data)) as unknown;
    } catch {
      const why =
        value.kid && current && value.kid !== current
          ? `value was written with key ${value.kid}, the configured key is ${current}`
          : 'wrong key or corrupted value';
      throw new BankInfoDecryptError(label, why);
    }
  }

  /**
   * Startup self-test: seal and open a sentinel with the configured key and
   * fail fast (with a clear message) if the round trip does not work.
   */
  static selfTest(): void {
    const sentinel = { selfTest: 'bank-info-cipher', n: 1 };
    let reason = 'round-trip mismatch';
    try {
      const sealed = BankInfoCipher.seal(sentinel);
      const back = BankInfoCipher.open(sealed, 'self-test') as typeof sentinel;
      if (BankInfoCipher.isEnvelope(sealed) && back.selfTest === sentinel.selfTest && back.n === 1) {
        return;
      }
    } catch (err) {
      // class name and error code only: never a message (could echo data)
      const code = (err as { code?: unknown } | null)?.code;
      reason = `${err instanceof Error ? err.name : 'non-error thrown'}${typeof code === 'string' ? `/${code}` : ''}`;
    }
    throw new Error(
      `FINANCE_ENCRYPTION_KEY self-test failed (${reason}): bank_info encryption cannot round-trip a sentinel. Check the key (64 hex characters) and the crypto runtime`,
    );
  }
}

/** Column transformer for jsonb / simple-json bank_info columns. */
export function createBankInfoTransformer(label: string): ValueTransformer {
  return {
    to: (value: unknown) => BankInfoCipher.seal(value),
    from: (value: unknown) => BankInfoCipher.open(value, label),
  };
}

export const bankInfoTransformer: ValueTransformer = createBankInfoTransformer('bank_info');

/** "****1234": last 4 characters (code points) only, for notification bodies and logs. */
export function maskAccountNumber(value: string | null | undefined): string {
  const chars = Array.from((value ?? '').replace(/\s+/g, ''));
  if (chars.length === 0) return '****';
  return chars.length <= 4 ? '****' : `****${chars.slice(-4).join('')}`;
}
