import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../common/testing/scratch-db';
import { WholeProductPrices1724850000000 } from './migrations/1724850000000-WholeProductPrices';

(process.env.TEST_DB_URL ? describe : describe.skip)(
  'WholeProductPrices migration (MQ-07, real PG)',
  () => {
    let ds: DataSource;
    beforeAll(async () => {
      ds = await openScratchDb('mq07_prices');
    });
    afterAll(async () => {
      await dropScratchDb(ds, 'mq07_prices');
    });

    const prices = async () =>
      (
        await ds.query(
          'SELECT selling_price::text AS p FROM inventory_variants ORDER BY id',
        )
      ).map((r: { p: string }) => r.p);

    it('cuts fractional prices, keeps the old ones, is repeatable and reversible', async () => {
      const migration = new WholeProductPrices1724850000000();
      const runner = ds.createQueryRunner();
      try {
        await migration.up(runner); // no table yet: skipped
        await runner.query(
          'CREATE TABLE inventory_variants (id int PRIMARY KEY, selling_price numeric(12,2) NOT NULL)',
        );
        await runner.query(
          'INSERT INTO inventory_variants VALUES (1, 2350.99), (2, 100), (3, 0.50), (4, 1.50)',
        );
        await migration.up(runner);
        await migration.up(runner);
        expect(await prices()).toEqual(['2350.00', '100.00', '0.50', '1.00']);
        const backup = await runner.query(
          'SELECT variant_id, old_price::text AS p FROM mq07_price_backup ORDER BY variant_id',
        );
        expect(backup).toEqual([
          { variant_id: 1, p: '2350.99' },
          { variant_id: 4, p: '1.50' },
        ]);
        await runner.query(
          'UPDATE inventory_variants SET selling_price = 9 WHERE id = 4',
        );
        await migration.down(runner);
        expect(await prices()).toEqual(['2350.99', '100.00', '0.50', '9.00']);
      } finally {
        await runner.release();
      }
    });
  },
);
