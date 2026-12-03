import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../common/testing/scratch-db';
import { WalletBalanceNonNegativeCheck1724500000000 } from './migrations/1724500000000-WalletBalanceNonNegativeCheck';
import { WalletAvailableMayBeNegative1724840000000 } from './migrations/1724840000000-WalletAvailableMayBeNegative';

(process.env.TEST_DB_URL ? describe : describe.skip)(
  'WalletAvailableMayBeNegative migration (MQ-04, real PG)',
  () => {
    let ds: DataSource;
    beforeAll(async () => {
      ds = await openScratchDb('t_mig_wallet_neg');
    });
    afterAll(async () => {
      await dropScratchDb(ds);
    });

    it('over the old constraint, run twice: negative available allowed, negative frozen refused, data kept', async () => {
      const qr = ds.createQueryRunner();
      try {
        await qr.query(
          `CREATE TABLE wallets (id uuid PRIMARY KEY, available_balance numeric(14,2), frozen_balance numeric(14,2))`,
        );
        await new WalletBalanceNonNegativeCheck1724500000000().up(qr);
        const id = randomUUID();
        await qr.query(`INSERT INTO wallets VALUES ($1, 50, 0)`, [id]);
        await expect(
          qr.query(`UPDATE wallets SET available_balance = -70`),
        ).rejects.toThrow('chk_wallets_balances_non_negative');
        const migration = new WalletAvailableMayBeNegative1724840000000();
        await migration.up(qr);
        await migration.up(qr);
        await qr.query(`UPDATE wallets SET available_balance = -70`);
        await expect(
          qr.query(`UPDATE wallets SET frozen_balance = -1`),
        ).rejects.toThrow('chk_wallets_frozen_non_negative');
        expect(
          await qr.query(
            `SELECT available_balance::text AS a, frozen_balance::text AS f FROM wallets`,
          ),
        ).toEqual([{ a: '-70.00', f: '0.00' }]);
      } finally {
        await qr.release();
      }
    });
  },
);
