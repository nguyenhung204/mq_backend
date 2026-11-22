import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR C5: automatic dividend credit. Two new tables, additive and idempotent.
 *
 *  - dividend_settlements: one row per quarter (UNIQUE quarter). The snapshot is frozen at the first run after the quarter
 *    locked (pool / remainder in bigint TWD cents, tax, rate intervals, fx rate and peg, lock and snapshot instants, hash).
 *  - dividend_settlement_items: one row per (quarter, account) (UNIQUE), amount in bigint TWD cents, points derived.
 *
 * DB-level guards (INV-D3/D4/D6): the snapshot columns can never change after insert; an item leaves PENDING exactly once
 * (CREDITED needs its wallet transaction set once, never again); nothing is deleted; no item is added once the settlement
 * left RUNNING; a settlement becomes COMPLETED only when no item is PENDING, sum(items) + remainder = pool and
 * paid_total = sum(CREDITED items). Wallet reason DIVIDEND needs no change: wallet_transactions.reason is a plain
 * varchar(32) with no CHECK.
 *
 * Robust on a database the ENTITY SYNC touched first (`src/database/dividend-settlement-sync-guard.ts` applies this again
 * after a sync, which drops the CHECKs, the partial index and the triggers it does not know). Not deployed yet: a dev DB
 * that ran an earlier version must revert and re-run it.
 */
export class DividendSettlements1724830000000 implements MigrationInterface {
  name = 'DividendSettlements1724830000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dividend_settlements" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "quarter" varchar(6) NOT NULL,
        "status" varchar(16) NOT NULL DEFAULT 'RUNNING',
        "pool_cents" bigint NOT NULL,
        "remainder_cents" bigint NOT NULL,
        "paid_total_twd_cents" bigint NOT NULL DEFAULT 0,
        "total_slots" integer NOT NULL,
        "item_count" integer NOT NULL,
        "tax_bps" integer NOT NULL,
        "rate_intervals" jsonb NOT NULL,
        "fx_rate" double precision NOT NULL,
        "point_usd_value" double precision NOT NULL,
        "lock_at" TIMESTAMPTZ NOT NULL,
        "snapshot_at" TIMESTAMPTZ NOT NULL,
        "report_hash" varchar(64) NOT NULL,
        "finished_at" TIMESTAMPTZ NULL,
        "meta" jsonb NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_dividend_settlements" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_dividend_settlements_quarter" ON "dividend_settlements" ("quarter")`,
    );
    const S = 'dividend_settlements';
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_quarter', `CHECK ("quarter" ~ '^[0-9]{4}Q[1-4]$')`, S);
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_status', `CHECK ("status" IN ('RUNNING', 'COMPLETED', 'FAILED'))`, S);
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_amounts', `CHECK ("pool_cents" >= 0 AND "remainder_cents" >= 0 AND "remainder_cents" <= "pool_cents" AND "paid_total_twd_cents" >= 0 AND "paid_total_twd_cents" <= "pool_cents")`, S);
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_counts', `CHECK ("total_slots" >= 0 AND "item_count" >= 0 AND "tax_bps" >= 0)`, S);
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_fx', `CHECK ("fx_rate" > 0 AND "point_usd_value" > 0)`, S);
    await this.addConstraint(queryRunner, 'ck_dividend_settlements_hash', `CHECK ("report_hash" ~ '^[0-9a-f]{64}$')`, S);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "dividend_settlement_items" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "quarter" varchar(6) NOT NULL,
        "user_id" uuid NOT NULL,
        "slots" integer NOT NULL,
        "amount_twd_cents" bigint NOT NULL,
        "points" numeric(14,2) NOT NULL,
        "status" varchar(24) NOT NULL DEFAULT 'PENDING',
        "wallet_tx_id" uuid NULL,
        "credited_at" TIMESTAMPTZ NULL,
        "meta" jsonb NULL,
        "attempts" integer NOT NULL DEFAULT 0,
        "last_error" text NULL,
        "last_attempt_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_dividend_settlement_items" PRIMARY KEY ("id")
      )
    `);
    const I = 'dividend_settlement_items';
    // failed-payment bookkeeping (fix round 2): a table built by the entity sync or by the first version of this migration gets them too
    await queryRunner.query(`ALTER TABLE "${I}" ADD COLUMN IF NOT EXISTS "attempts" integer NOT NULL DEFAULT 0`);
    await queryRunner.query(`ALTER TABLE "${I}" ADD COLUMN IF NOT EXISTS "last_error" text NULL`);
    await queryRunner.query(`ALTER TABLE "${I}" ADD COLUMN IF NOT EXISTS "last_attempt_at" TIMESTAMPTZ NULL`);
    await this.addConstraint(queryRunner, 'ck_dividend_settlement_items_attempts', `CHECK ("attempts" >= 0)`, I);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_dividend_settlement_items_quarter_user" ON "${I}" ("quarter", "user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_dividend_settlement_items_quarter_status" ON "${I}" ("quarter", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_dividend_settlement_items_user" ON "${I}" ("user_id", "quarter")`,
    );
    // one wallet transaction pays at most one item
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_dividend_settlement_items_wallet_tx" ON "${I}" ("wallet_tx_id") WHERE "wallet_tx_id" IS NOT NULL`,
    );
    await this.addConstraint(queryRunner, 'ck_dividend_settlement_items_status', `CHECK ("status" IN ('PENDING', 'CREDITED', 'SKIPPED_ZERO', 'SKIPPED_NO_WALLET'))`, I);
    await this.addConstraint(queryRunner, 'ck_dividend_settlement_items_amounts', `CHECK ("amount_twd_cents" >= 0 AND "points" >= 0 AND "slots" > 0)`, I);
    await this.addConstraint(queryRunner, 'ck_dividend_settlement_items_tx', `CHECK ("wallet_tx_id" IS NULL OR "status" = 'CREDITED')`, I);
    await this.addConstraint(queryRunner, 'fk_dividend_settlement_items_quarter', `FOREIGN KEY ("quarter") REFERENCES "dividend_settlements" ("quarter") ON DELETE RESTRICT`, I);

    // settlements: snapshot immutable, terminal states, no delete, COMPLETED only when the books balance (INV-D3 / D4)
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION dividend_settlements_guard() RETURNS trigger AS $$
      DECLARE
        sum_all numeric; sum_paid numeric; n_all integer; n_pending integer; n_bad integer;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'dividend_settlements rows are never deleted (quarter %)', OLD.quarter;
        END IF;
        IF TG_OP = 'INSERT' THEN
          -- born RUNNING (items follow), or FAILED with no items; COMPLETED only for an empty quarter whose books balance trivially
          IF NEW.paid_total_twd_cents <> 0 THEN
            RAISE EXCEPTION 'a new dividend settlement (quarter %) cannot start with a paid total', NEW.quarter;
          END IF;
          IF NEW.status = 'COMPLETED' AND (NEW.item_count <> 0 OR NEW.remainder_cents <> NEW.pool_cents) THEN
            RAISE EXCEPTION 'dividend settlement % cannot be inserted as COMPLETED: it has items or does not balance', NEW.quarter;
          END IF;
          IF NEW.status = 'FAILED' AND NEW.item_count <> 0 THEN
            RAISE EXCEPTION 'dividend settlement % cannot be inserted as FAILED with items', NEW.quarter;
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.quarter <> OLD.quarter OR NEW.pool_cents <> OLD.pool_cents OR NEW.remainder_cents <> OLD.remainder_cents
           OR NEW.total_slots <> OLD.total_slots OR NEW.item_count <> OLD.item_count OR NEW.tax_bps <> OLD.tax_bps
           OR NEW.rate_intervals IS DISTINCT FROM OLD.rate_intervals OR NEW.fx_rate <> OLD.fx_rate
           OR NEW.point_usd_value <> OLD.point_usd_value OR NEW.lock_at <> OLD.lock_at
           OR NEW.snapshot_at <> OLD.snapshot_at OR NEW.report_hash <> OLD.report_hash THEN
          RAISE EXCEPTION 'the snapshot of dividend settlement % is immutable', OLD.quarter;
        END IF;
        IF OLD.status <> 'RUNNING' AND (NEW.status <> OLD.status OR NEW.paid_total_twd_cents <> OLD.paid_total_twd_cents) THEN
          RAISE EXCEPTION 'dividend settlement % is % and cannot change', OLD.quarter, OLD.status;
        END IF;
        IF NEW.status = 'COMPLETED' AND OLD.status = 'RUNNING' THEN
          SELECT COALESCE(SUM(amount_twd_cents), 0), COALESCE(SUM(amount_twd_cents) FILTER (WHERE status = 'CREDITED'), 0),
                 COUNT(*), COUNT(*) FILTER (WHERE status = 'PENDING'),
                 COUNT(*) FILTER (WHERE status = 'CREDITED' AND wallet_tx_id IS NULL)
            INTO sum_all, sum_paid, n_all, n_pending, n_bad
            FROM dividend_settlement_items WHERE quarter = NEW.quarter;
          IF n_pending > 0 OR n_bad > 0 OR n_all <> NEW.item_count THEN
            RAISE EXCEPTION 'dividend settlement % cannot complete: % pending, % credited without a wallet transaction, % items of %',
              NEW.quarter, n_pending, n_bad, n_all, NEW.item_count;
          END IF;
          IF sum_all + NEW.remainder_cents <> NEW.pool_cents THEN
            RAISE EXCEPTION 'dividend settlement % does not balance: items % + remainder % <> pool %',
              NEW.quarter, sum_all, NEW.remainder_cents, NEW.pool_cents;
          END IF;
          IF sum_paid <> NEW.paid_total_twd_cents THEN
            RAISE EXCEPTION 'dividend settlement % paid total % <> credited items %', NEW.quarter, NEW.paid_total_twd_cents, sum_paid;
          END IF;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlements_guard" ON "${S}"`);
    await queryRunner.query(`
      CREATE TRIGGER "trg_dividend_settlements_guard"
      BEFORE INSERT OR UPDATE OR DELETE ON "${S}"
      FOR EACH ROW EXECUTE FUNCTION dividend_settlements_guard()
    `);

    // items: amounts frozen, one exit from PENDING, wallet transaction set once, no delete, no insert after RUNNING
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION dividend_settlement_items_guard() RETURNS trigger AS $$
      DECLARE st text;
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'dividend_settlement_items rows are never deleted';
        END IF;
        IF TG_OP = 'INSERT' THEN
          SELECT status INTO st FROM dividend_settlements WHERE quarter = NEW.quarter;
          IF st IS DISTINCT FROM 'RUNNING' THEN
            RAISE EXCEPTION 'no item can be added to dividend settlement % (status %)', NEW.quarter, st;
          END IF;
          -- an item is born PENDING (or SKIPPED_ZERO): nothing can be inserted as already paid
          IF NEW.status NOT IN ('PENDING', 'SKIPPED_ZERO') OR NEW.wallet_tx_id IS NOT NULL OR NEW.credited_at IS NOT NULL THEN
            RAISE EXCEPTION 'dividend item for % cannot be inserted as %', NEW.quarter, NEW.status;
          END IF;
          RETURN NEW;
        END IF;
        IF NEW.quarter <> OLD.quarter OR NEW.user_id <> OLD.user_id OR NEW.slots <> OLD.slots
           OR NEW.amount_twd_cents <> OLD.amount_twd_cents OR NEW.points <> OLD.points THEN
          RAISE EXCEPTION 'the amount of dividend item % is immutable', OLD.id;
        END IF;
        IF OLD.status = 'PENDING' THEN
          IF NEW.status <> 'PENDING' THEN
            -- an item is paid / skipped only while its settlement is RUNNING; the share lock makes a concurrent
            -- RUNNING -> FAILED wait for this transaction, so nothing is credited after a FAILED is visible
            SELECT status INTO st FROM dividend_settlements WHERE quarter = OLD.quarter FOR SHARE;
            IF st IS DISTINCT FROM 'RUNNING' THEN
              RAISE EXCEPTION 'dividend settlement % is %: its items can no longer be paid', OLD.quarter, st;
            END IF;
          END IF;
          RETURN NEW;
        END IF;
        -- a CREDITED item may get its wallet transaction once, in the transaction that credited it
        IF OLD.status = 'CREDITED' AND NEW.status = 'CREDITED' AND OLD.wallet_tx_id IS NULL AND NEW.wallet_tx_id IS NOT NULL
           AND NEW.credited_at IS NOT DISTINCT FROM OLD.credited_at THEN
          RETURN NEW;
        END IF;
        IF NEW.status = OLD.status AND NEW.wallet_tx_id IS NOT DISTINCT FROM OLD.wallet_tx_id
           AND NEW.credited_at IS NOT DISTINCT FROM OLD.credited_at AND NEW.meta IS NOT DISTINCT FROM OLD.meta THEN
          RETURN NEW;
        END IF;
        RAISE EXCEPTION 'dividend item % is % and cannot change', OLD.id, OLD.status;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlement_items_guard" ON "${I}"`);
    await queryRunner.query(`
      CREATE TRIGGER "trg_dividend_settlement_items_guard"
      BEFORE INSERT OR UPDATE OR DELETE ON "${I}"
      FOR EACH ROW EXECUTE FUNCTION dividend_settlement_items_guard()
    `);
    await this.addTruncateGuards(queryRunner);

    // the wallet side: one DIVIDEND credit per item, enforced by the database (the wallet table has no idempotency column of its own)
    await queryRunner.query(`
      DO $$
      BEGIN
        IF to_regclass('wallet_transactions') IS NOT NULL THEN
          CREATE UNIQUE INDEX IF NOT EXISTS "uq_wallet_transactions_dividend_ref"
            ON "wallet_transactions" ("ref_type", "ref_id") WHERE "reason" = 'DIVIDEND';
        END IF;
      END
      $$
    `);
  }

  private async addTruncateGuards(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION dividend_settlements_no_truncate() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '% is never truncated (dividend settlement ledger)', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `);
    for (const t of ['dividend_settlements', 'dividend_settlement_items']) {
      await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_${t}_no_truncate" ON "${t}"`);
      await queryRunner.query(`
        CREATE TRIGGER "trg_${t}_no_truncate"
        BEFORE TRUNCATE ON "${t}"
        FOR EACH STATEMENT EXECUTE FUNCTION dividend_settlements_no_truncate()
      `);
    }
  }

  private async addConstraint(queryRunner: QueryRunner, name: string, definition: string, table: string): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
          WHERE conname = '${name}' AND conrelid = '${table}'::regclass
        ) THEN
          ALTER TABLE "${table}" ADD CONSTRAINT "${name}" ${definition};
        END IF;
      END
      $$
    `);
  }

  /** WARNING: drops the dividend ledger tables (items and settlements, i.e. the record of what was paid). Never run in production. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_wallet_transactions_dividend_ref"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlement_items_guard" ON "dividend_settlement_items"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlements_guard" ON "dividend_settlements"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlement_items_no_truncate" ON "dividend_settlement_items"`);
    await queryRunner.query(`DROP TRIGGER IF EXISTS "trg_dividend_settlements_no_truncate" ON "dividend_settlements"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "dividend_settlement_items"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "dividend_settlements"`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS dividend_settlement_items_guard()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS dividend_settlements_guard()`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS dividend_settlements_no_truncate()`);
  }
}
