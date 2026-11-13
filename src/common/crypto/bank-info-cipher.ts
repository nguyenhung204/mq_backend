import { ValueTransformer } from 'typeorm';

/** The subset of FinanceCryptoService the cipher needs. */
export interface StringCipher {
  encrypt(plain: string): string;
  decrypt(payload: string): string;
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
    return {
      __enc: BANK_INFO_ENVELOPE_VERSION,
      data: BankInfoCipher.cipher.encrypt(JSON.stringify(value)),
    } satisfies BankInfoEnvelope;
  }

  static open(value: unknown): unknown {
    if (!BankInfoCipher.isEnvelope(value)) {
      return value; // legacy plaintext or null
    }
    if (!BankInfoCipher.cipher) {
      throw new Error('BankInfoCipher is not configured');
    }
    return JSON.parse(BankInfoCipher.cipher.decrypt(value.data)) as unknown;
  }
}

/** Column transformer for jsonb / simple-json bank_info columns. */
export const bankInfoTransformer: ValueTransformer = {
  to: (value: unknown) => BankInfoCipher.seal(value),
  from: (value: unknown) => BankInfoCipher.open(value),
};

/** "****1234": last 4 characters only, for notification bodies and logs. */
export function maskAccountNumber(value: string | null | undefined): string {
  const s = (value ?? '').replace(/\s+/g, '');
  if (!s) return '****';
  return s.length <= 4 ? '****' : `****${s.slice(-4)}`;
}
