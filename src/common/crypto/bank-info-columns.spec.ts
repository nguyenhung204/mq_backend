import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { FinanceCryptoService } from '../../modules/finance/shared/finance-crypto.service';
import { Shop } from '../../modules/shops/entities/shop.entity';
import { PayoutRequest } from '../../modules/wallet/entities/payout-request.entity';
import { RmaRequest } from '../../modules/orders/entities/rma-request.entity';
import { BankInfoCipher } from './bank-info-cipher';

const info = { bankName: 'VCB', accountNumber: '9704123412341234', accountName: 'A B' };

/**
 * Drives the real TypeORM Postgres driver conversion for the three bank_info
 * columns (no database connection): what is written to / hydrated from SQL.
 */
describe('bank_info columns use the cipher through the TypeORM driver (S4)', () => {
  let ds: DataSource;
  beforeAll(async () => {
    new FinanceCryptoService({ getOrThrow: () => '22'.repeat(32) } as unknown as ConfigService);
    ds = new DataSource({
      type: 'postgres',
      entities: [Shop, PayoutRequest, RmaRequest],
    });
    await (ds as unknown as { buildMetadatas(): Promise<void> }).buildMetadatas();
  });
  afterAll(() => BankInfoCipher.configure(null));

  it.each([
    [Shop, 'bankInfo'],
    [PayoutRequest, 'bankInfo'],
    [RmaRequest, 'bankInfo'],
  ] as const)('%p.%s: write is ciphertext, read accepts ciphertext and legacy plaintext', (entity, prop) => {
    const column = ds.getMetadata(entity).findColumnWithPropertyName(prop)!;
    const driver = ds.driver;
    const written = driver.preparePersistentValue(info, column) as string;
    expect(typeof written).toBe('string');
    expect(written).not.toContain('9704123412341234');
    expect(written).toContain('"__enc":"v1"');

    // what pg hands back: jsonb is parsed, simple-json is a text column
    const raw = column.type === 'simple-json' ? written : JSON.parse(written);
    expect(driver.prepareHydratedValue(raw, column)).toEqual(info);

    const legacyRaw = column.type === 'simple-json' ? JSON.stringify(info) : info;
    expect(driver.prepareHydratedValue(legacyRaw, column)).toEqual(info);
  });
});
