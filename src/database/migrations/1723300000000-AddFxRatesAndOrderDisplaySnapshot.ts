import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFxRatesAndOrderDisplaySnapshot1723300000000
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS fx_rates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        base_currency VARCHAR(3) NOT NULL DEFAULT 'TWD',
        quote_currency VARCHAR(3) NOT NULL,
        rate NUMERIC(18, 8) NOT NULL,
        effective_at TIMESTAMPTZ NOT NULL,
        source VARCHAR(16) NOT NULL DEFAULT 'seed',
        created_by UUID NULL,
        note VARCHAR(500) NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (base_currency, quote_currency, effective_at)
      );
    `);

    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS idx_fx_rates_effective
        ON fx_rates (base_currency, quote_currency, effective_at DESC);
    `);

    const orders = await queryRunner.getTable('orders');
    if (orders) {
      await queryRunner.query(`
        ALTER TABLE orders
          ADD COLUMN IF NOT EXISTS display_currency VARCHAR(3) NULL,
          ADD COLUMN IF NOT EXISTS fx_rate NUMERIC(18, 8) NULL,
          ADD COLUMN IF NOT EXISTS fx_as_of TIMESTAMPTZ NULL,
          ADD COLUMN IF NOT EXISTS display_total NUMERIC(12, 2) NULL;
      `);
    }

    const seedAt = new Date().toISOString();
    const seedNote =
      'Mid-market estimate ~Aug 2026; update via Admin FX before go-live';
    const rates: Array<[string, number]> = [
      ['TWD', 1],
      ['MYR', 0.1269],
      ['SGD', 0.0398],
      ['VND', 814.09],
      ['USD', 0.031],
    ];

    for (const [quote, rate] of rates) {
      // Quote is from a fixed allow-list — safe to embed; avoids PG param type ambiguity.
      await queryRunner.query(
        `
        INSERT INTO fx_rates (base_currency, quote_currency, rate, effective_at, source, note)
        SELECT 'TWD', '${quote}', ${rate}, '${seedAt}'::timestamptz, 'seed', '${seedNote.replace(/'/g, "''")}'
        WHERE NOT EXISTS (
          SELECT 1 FROM fx_rates fr
          WHERE fr.base_currency = 'TWD' AND fr.quote_currency = '${quote}'
        );
      `,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const orders = await queryRunner.getTable('orders');
    if (orders) {
      await queryRunner.query(`
        ALTER TABLE orders
          DROP COLUMN IF EXISTS display_total,
          DROP COLUMN IF EXISTS fx_as_of,
          DROP COLUMN IF EXISTS fx_rate,
          DROP COLUMN IF EXISTS display_currency;
      `);
    }

    await queryRunner.query(`DROP INDEX IF EXISTS idx_fx_rates_effective;`);
    await queryRunner.query(`DROP TABLE IF EXISTS fx_rates;`);
  }
}
