import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BankInfoCipher, keyIdOf } from '../../../common/crypto/bank-info-cipher';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

/**
 * AES-256-GCM helper for finance gateway secrets.
 * Stored format: base64(iv).base64(tag).base64(ciphertext)
 */
@Injectable()
export class FinanceCryptoService {
  private readonly key: Buffer;
  /** Short non-secret key id written into new bank_info envelopes. */
  readonly keyId: string;

  constructor(config: ConfigService) {
    const hex = config.getOrThrow<string>('financeEncryptionKey');
    this.key = Buffer.from(hex, 'hex');
    if (this.key.length !== 32) {
      throw new Error(
        'financeEncryptionKey must be 32 bytes (64 hex characters)',
      );
    }
    this.keyId = keyIdOf(this.key);
    // S4: bank_info columns encrypt/decrypt through this service's key.
    BankInfoCipher.configure(this);
    BankInfoCipher.selfTest(); // fail fast on a broken key
  }

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plain, 'utf8'),
      cipher.final(),
    ]);
    const tag = cipher.getAuthTag();
    return [
      iv.toString('base64'),
      tag.toString('base64'),
      encrypted.toString('base64'),
    ].join('.');
  }

  decrypt(payload: string): string {
    const [ivB64, tagB64, dataB64] = payload.split('.');
    if (!ivB64 || !tagB64 || !dataB64) {
      throw new Error('Invalid encrypted payload');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.key,
      Buffer.from(ivB64, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(dataB64, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8');
  }
}
