import 'reflect-metadata';
import { dividendSettlementsAfterSync } from '../../database/dividend-settlement-sync-guard';
import { DividendSettlementKit, openDividendSettlementDb } from '../../common/testing/dividend-settlement-kit';

const URL = process.env.TEST_DB_URL;

/**
 * C5 dev-sync robustness: TYPEORM_SYNC=true builds the tables from the entities and drops what the entities do not declare.
 * The guard (the idempotent migration) must put CHECKs, the wallet-transaction unique index, the FK and the triggers back.
 */
(URL ? describe : describe.skip)('C5 sync guard (entity sync touches the DB first)', () => {
  jest.setTimeout(120000);
  let kit: DividendSettlementKit;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_c5_sync');
  });
  afterAll(async () => {
    await kit.close();
  });

  const inventory = async () => ({
    checks: (
      await kit.ds.query(
        `SELECT conname FROM pg_constraint WHERE conrelid IN ('dividend_settlements'::regclass, 'dividend_settlement_items'::regclass) AND contype IN ('c', 'f') ORDER BY 1`,
      )
    ).map((r: { conname: string }) => r.conname),
    triggers: (
      await kit.ds.query(
        `SELECT tgname FROM pg_trigger WHERE tgrelid IN ('dividend_settlements'::regclass, 'dividend_settlement_items'::regclass) AND NOT tgisinternal ORDER BY 1`,
      )
    ).map((r: { tgname: string }) => r.tgname),
    indexes: (
      await kit.ds.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND tablename IN ('dividend_settlements', 'dividend_settlement_items') ORDER BY 1`,
      )
    ).map((r: { indexname: string }) => r.indexname),
  });

  it('after a fresh entity sync the guard restores everything the migration defines; running it again changes nothing', async () => {
    const full = await inventory();
    expect(full.checks).toEqual(
      expect.arrayContaining([
        'ck_dividend_settlements_status',
        'ck_dividend_settlements_amounts',
        'ck_dividend_settlement_items_status',
        'ck_dividend_settlement_items_tx',
        'fk_dividend_settlement_items_quarter',
      ]),
    );
    expect(full.indexes).toEqual(expect.arrayContaining(['uq_dividend_settlements_quarter', 'uq_dividend_settlement_items_quarter_user', 'uq_dividend_settlement_items_wallet_tx']));
    // simulate what a later `synchronize()` does to objects the entities do not know
    await kit.ds.query(`ALTER TABLE dividend_settlement_items DROP CONSTRAINT ck_dividend_settlement_items_tx`);
    await kit.ds.query(`ALTER TABLE dividend_settlement_items DROP CONSTRAINT fk_dividend_settlement_items_quarter`);
    await kit.ds.query(`DROP INDEX uq_dividend_settlement_items_wallet_tx`);
    await kit.ds.query(`DROP TRIGGER trg_dividend_settlements_guard ON dividend_settlements`);
    await kit.ds.query(`DROP INDEX uq_wallet_transactions_dividend_ref`);
    await kit.ds.query(`ALTER TABLE dividend_settlement_items DROP COLUMN attempts`);
    expect((await inventory()).triggers).not.toEqual(full.triggers);
    await dividendSettlementsAfterSync(kit.ds);
    expect(await inventory()).toEqual(full);
    expect(await kit.ds.query(`SELECT 1 FROM pg_indexes WHERE indexname = 'uq_wallet_transactions_dividend_ref' AND schemaname = current_schema()`)).toHaveLength(1); // the wallet-side index is back
    expect(await kit.ds.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'dividend_settlement_items' AND column_name = 'attempts' AND table_schema = current_schema()`)).toHaveLength(1);
    await dividendSettlementsAfterSync(kit.ds);
    expect(await inventory()).toEqual(full);
  });

  it('a real synchronize() on the sync-built schema leaves the tables usable, and the guard afterwards restores the DB guards', async () => {
    await kit.ds.synchronize();
    await dividendSettlementsAfterSync(kit.ds);
    await kit.cleanSlate();
    await kit.mkOrder('1000.00');
    await kit.addSlots(await kit.mkUser(10), 1);
    await kit.setSwitch(true);
    expect(await kit.service.runQuarter('2026Q3')).toMatchObject({ outcome: 'COMPLETED', credited: 1 });
    await expect(kit.ds.query(`UPDATE dividend_settlements SET pool_cents = 1`)).rejects.toThrow(/immutable/);
  });
});
