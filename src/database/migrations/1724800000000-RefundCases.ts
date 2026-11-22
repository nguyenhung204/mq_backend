import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * CR C2 (client Q20/Q25): one tracking record per refund owed to a buyer (a cancelled paid order or an
 * approved RMA) plus an append-only event history. The platform moves no money: the seller transfers
 * outside the system and the case records who said what and when.
 *
 * No foreign keys from refund_cases to orders / shops / users on purpose: this is accounting evidence that
 * must survive the deletion or anonymisation of those rows (DSAR); lists use INNER JOINs, so a missing parent
 * would hide a case: that is why parents are never hard-deleted. The events table does reference its case.
 *
 * NOTE (not deployed yet, edited in place): a dev database that already ran an EARLIER version of this migration
 * must revert and re-run it (or be recreated) to get the later triggers / index. Every statement here is
 * CREATE OR REPLACE / DROP ... IF EXISTS + CREATE / IF NOT EXISTS, so running it again is safe.
 *
 * Additive and idempotent (new tables, functions and triggers only; nothing existing is altered).
 *  - refund_cases: mutable status row. Identity and amount columns are immutable (trigger), rows cannot be
 *    deleted or truncated, and a deferred constraint trigger rejects a commit in which the status has no
 *    matching event (INV-R1: every state change has an event row).
 *  - refund_case_events: append-only (row trigger UPDATE/DELETE + statement trigger TRUNCATE), `at` is
 *    clock_timestamp() so events of one case sort in commit order.
 */
/**
 * FROZEN copy of the movement-instant expression of the commission export (credited_at for credits, created_at
 * otherwise). A migration must not import application code: if the export changes, add a NEW migration.
 */
const MOVEMENT_AT_SQL = `CASE WHEN (CASE
      WHEN commission_ledger.meta->>'reversal' = 'true' THEN 'REVERSAL'
      WHEN commission_ledger.status = 'CREDITED' OR commission_ledger.credited_at IS NOT NULL OR commission_ledger.wallet_tx_id IS NOT NULL THEN 'CREDIT'
      WHEN commission_ledger.status = 'PENDING' THEN 'PENDING'
      ELSE 'VOID' END) = 'CREDIT' THEN COALESCE(commission_ledger.credited_at, commission_ledger.created_at) ELSE commission_ledger.created_at END`;

export class RefundCases1724800000000 implements MigrationInterface {
  name = 'RefundCases1724800000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "refund_cases" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "order_id" uuid NOT NULL,
        "source_type" varchar(8) NOT NULL,
        "source_id" uuid NOT NULL,
        "shop_id" uuid NOT NULL,
        "buyer_id" uuid NOT NULL,
        "amount_cents" bigint NOT NULL,
        "currency" varchar(8) NOT NULL,
        "display_currency" varchar(3) NULL,
        "display_amount_cents" bigint NULL,
        "fx_rate" numeric(18,8) NULL,
        "is_partial" boolean NOT NULL DEFAULT false,
        "status" varchar(24) NOT NULL DEFAULT 'OPEN',
        "event_seq" integer NOT NULL DEFAULT 1,
        "seller_marked_at" TIMESTAMPTZ NULL,
        "seller_reference" varchar(120) NULL,
        "buyer_confirmed_at" TIMESTAMPTZ NULL,
        "disputed_at" TIMESTAMPTZ NULL,
        "closed_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_refund_cases" PRIMARY KEY ("id")
      )
    `);
    // CHECK constraints are added separately so a table that TypeORM synchronize created first still gets them
    await this.addCheck(
      queryRunner,
      'refund_cases',
      'ck_refund_cases_status',
      `"status" IN ('OPEN','SELLER_MARKED_PAID','BUYER_CONFIRMED','BUYER_DISPUTED','CLOSED')`,
    );
    await this.addCheck(
      queryRunner,
      'refund_cases',
      'ck_refund_cases_source',
      `"source_type" IN ('CANCEL','RMA')`,
    );
    await this.addCheck(
      queryRunner,
      'refund_cases',
      'ck_refund_cases_amount',
      `"amount_cents" > 0`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_refund_cases_source" ON "refund_cases" ("source_type", "source_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_refund_cases_status_created" ON "refund_cases" ("status", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_refund_cases_shop" ON "refund_cases" ("shop_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_refund_cases_buyer" ON "refund_cases" ("buyer_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_refund_cases_order" ON "refund_cases" ("order_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "refund_case_events" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "case_id" uuid NOT NULL,
        "seq" integer NOT NULL,
        "at" TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
        "kind" varchar(24) NOT NULL,
        "actor_id" uuid NULL,
        "actor_role" varchar(16) NOT NULL,
        "on_behalf_of" varchar(8) NULL,
        "from_status" varchar(24) NULL,
        "to_status" varchar(24) NOT NULL,
        "amount_cents" bigint NOT NULL,
        "note" text NULL,
        "reference" varchar(120) NULL,
        CONSTRAINT "pk_refund_case_events" PRIMARY KEY ("id"),
        CONSTRAINT "fk_refund_case_events_case" FOREIGN KEY ("case_id") REFERENCES "refund_cases" ("id") ON DELETE RESTRICT
      )
    `);
    await this.addCheck(
      queryRunner,
      'refund_case_events',
      'ck_refund_case_events_kind',
      `"kind" IN ('CREATED','SELLER_MARK_PAID','BUYER_CONFIRM','BUYER_DISPUTE','AUTO_CLOSE','ADMIN_OVERRIDE','RMA_SYNC')`,
    );
    await this.addCheck(
      queryRunner,
      'refund_case_events',
      'ck_refund_case_events_role',
      `"actor_role" IN ('BUYER','SELLER','ADMIN','SUPER_ADMIN','STAFF','SYSTEM')`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_refund_case_events_seq" ON "refund_case_events" ("case_id", "seq")`,
    );

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION refund_case_events_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'refund_case_events is append-only';
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_append_only" ON "refund_case_events"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_refund_case_events_append_only"
      BEFORE UPDATE OR DELETE ON "refund_case_events"
      FOR EACH ROW EXECUTE FUNCTION refund_case_events_append_only()
    `);
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION append_only_truncate_guard() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only: TRUNCATE is not allowed', TG_TABLE_NAME;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_no_truncate" ON "refund_case_events"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_refund_case_events_no_truncate"
      BEFORE TRUNCATE ON "refund_case_events"
      FOR EACH STATEMENT EXECUTE FUNCTION append_only_truncate_guard()
    `);

    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION refund_cases_guard() RETURNS trigger AS $$
      BEGIN
        IF TG_OP = 'DELETE' THEN
          RAISE EXCEPTION 'refund_cases rows cannot be deleted';
        END IF;
        IF NEW.order_id IS DISTINCT FROM OLD.order_id
          OR NEW.source_type IS DISTINCT FROM OLD.source_type
          OR NEW.source_id IS DISTINCT FROM OLD.source_id
          OR NEW.shop_id IS DISTINCT FROM OLD.shop_id
          OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id
          OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents
          OR NEW.currency IS DISTINCT FROM OLD.currency
          OR NEW.display_currency IS DISTINCT FROM OLD.display_currency
          OR NEW.display_amount_cents IS DISTINCT FROM OLD.display_amount_cents
          OR NEW.fx_rate IS DISTINCT FROM OLD.fx_rate
          OR NEW.is_partial IS DISTINCT FROM OLD.is_partial
          OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
          RAISE EXCEPTION 'refund_cases identity and amount columns are immutable';
        END IF;
        IF NEW.event_seq IS DISTINCT FROM OLD.event_seq THEN
          -- one step forward, paired with the event that is already appended (status chain: from = old, to = new)
          IF NEW.event_seq <> OLD.event_seq + 1 OR NOT EXISTS (
            SELECT 1 FROM refund_case_events e
            WHERE e.case_id = NEW.id AND e.seq = NEW.event_seq
              AND e.from_status = OLD.status AND e.to_status = NEW.status
          ) THEN
            RAISE EXCEPTION 'refund case % has no matching event for this change (seq % -> %)', NEW.id, OLD.event_seq, NEW.event_seq;
          END IF;
          -- the stamps must describe the status the event moved to (no forged or stale stamps next to a legal event)
          IF (NEW.status = 'OPEN' AND (NEW.seller_marked_at IS NOT NULL OR NEW.seller_reference IS NOT NULL OR NEW.disputed_at IS NOT NULL
                OR NEW.buyer_confirmed_at IS NOT NULL OR NEW.closed_at IS NOT NULL))
            OR (NEW.status = 'SELLER_MARKED_PAID' AND (NEW.seller_marked_at IS NULL OR NEW.disputed_at IS NOT NULL
                OR NEW.buyer_confirmed_at IS NOT NULL OR NEW.closed_at IS NOT NULL))
            OR (NEW.status = 'BUYER_DISPUTED' AND (NEW.disputed_at IS NULL OR NEW.buyer_confirmed_at IS NOT NULL OR NEW.closed_at IS NOT NULL
                OR NEW.seller_marked_at IS DISTINCT FROM OLD.seller_marked_at OR NEW.seller_reference IS DISTINCT FROM OLD.seller_reference))
            OR (NEW.status = 'BUYER_CONFIRMED' AND (NEW.buyer_confirmed_at IS NULL OR NEW.disputed_at IS NOT NULL OR NEW.closed_at IS NOT NULL
                OR NEW.seller_marked_at IS DISTINCT FROM OLD.seller_marked_at OR NEW.seller_reference IS DISTINCT FROM OLD.seller_reference))
            OR (NEW.status = 'CLOSED' AND (NEW.closed_at IS NULL OR NEW.disputed_at IS NOT NULL
                OR NEW.buyer_confirmed_at IS DISTINCT FROM OLD.buyer_confirmed_at
                OR NEW.seller_marked_at IS DISTINCT FROM OLD.seller_marked_at OR NEW.seller_reference IS DISTINCT FROM OLD.seller_reference))
          THEN
            RAISE EXCEPTION 'refund case % has no matching event: stamps do not fit status %', NEW.id, NEW.status;
          END IF;
        ELSIF NEW.status IS DISTINCT FROM OLD.status
          OR NEW.seller_marked_at IS DISTINCT FROM OLD.seller_marked_at
          OR NEW.seller_reference IS DISTINCT FROM OLD.seller_reference
          OR NEW.buyer_confirmed_at IS DISTINCT FROM OLD.buyer_confirmed_at
          OR NEW.disputed_at IS DISTINCT FROM OLD.disputed_at
          OR NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
          RAISE EXCEPTION 'refund case % has no matching event: status and stamps change only together with a new event', NEW.id;
        END IF;
        NEW.updated_at := now(); -- server controlled
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_guard" ON "refund_cases"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_refund_cases_guard"
      BEFORE UPDATE OR DELETE ON "refund_cases"
      FOR EACH ROW EXECUTE FUNCTION refund_cases_guard()
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_no_truncate" ON "refund_cases"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_refund_cases_no_truncate"
      BEFORE TRUNCATE ON "refund_cases"
      FOR EACH STATEMENT EXECUTE FUNCTION append_only_truncate_guard()
    `);

    // events are appended in order: seq contiguous, from_status = the case's current status, same amount
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION refund_case_events_insert_guard() RETURNS trigger AS $$
      DECLARE c refund_cases%ROWTYPE;
      BEGIN
        SELECT * INTO c FROM refund_cases WHERE id = NEW.case_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'refund case event for an unknown case';
        END IF;
        IF NEW.amount_cents <> c.amount_cents THEN
          RAISE EXCEPTION 'refund case event amount differs from the case amount';
        END IF;
        IF NEW.seq = 1 THEN
          IF NEW.from_status IS NOT NULL THEN
            RAISE EXCEPTION 'the first refund case event has no from_status';
          END IF;
        ELSIF NEW.seq <> (SELECT COALESCE(MAX(seq), 0) + 1 FROM refund_case_events WHERE case_id = NEW.case_id)
          OR NEW.from_status IS DISTINCT FROM c.status THEN
          RAISE EXCEPTION 'refund case event out of order (seq %, from %, case is %)', NEW.seq, NEW.from_status, c.status;
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_insert_guard" ON "refund_case_events"`,
    );
    await queryRunner.query(`
      CREATE TRIGGER "trg_refund_case_events_insert_guard"
      BEFORE INSERT ON "refund_case_events"
      FOR EACH ROW EXECUTE FUNCTION refund_case_events_insert_guard()
    `);

    // every event must be reachable at commit: not beyond the case's event_seq, and the latest one is the case's state
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION refund_case_events_case_check() RETURNS trigger AS $$
      DECLARE c refund_cases%ROWTYPE;
      BEGIN
        SELECT * INTO c FROM refund_cases WHERE id = NEW.case_id;
        IF NOT FOUND OR c.event_seq < NEW.seq OR (c.event_seq = NEW.seq AND c.status <> NEW.to_status) THEN
          RAISE EXCEPTION 'refund case % has no matching event move for event seq %', NEW.case_id, NEW.seq;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_case_check" ON "refund_case_events"`,
    );
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER "trg_refund_case_events_case_check"
      AFTER INSERT ON "refund_case_events"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION refund_case_events_case_check()
    `);

    // INV-R1 at the database: at commit, the case status must equal the to_status of its event number event_seq
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION refund_cases_event_check() RETURNS trigger AS $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM refund_case_events e
          WHERE e.case_id = NEW.id AND e.seq = NEW.event_seq AND e.to_status = NEW.status
        ) THEN
          RAISE EXCEPTION 'refund case % status % has no matching event (seq %)', NEW.id, NEW.status, NEW.event_seq;
        END IF;
        RETURN NULL;
      END;
      $$ LANGUAGE plpgsql
    `);
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_event_check" ON "refund_cases"`,
    );
    await queryRunner.query(`
      CREATE CONSTRAINT TRIGGER "trg_refund_cases_event_check"
      AFTER INSERT OR UPDATE ON "refund_cases"
      DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW EXECUTE FUNCTION refund_cases_event_check()
    `);

    // accounting export of the commission ledger: range queries on the movement instant (credited_at for
    // credits, created_at otherwise) must not scan the table. Guarded: the table belongs to an earlier phase.
    await queryRunner.query(`
      DO $$ BEGIN
        IF to_regclass('commission_ledger') IS NOT NULL THEN
          CREATE INDEX IF NOT EXISTS "idx_commission_ledger_movement_at"
            ON "commission_ledger" ((${MOVEMENT_AT_SQL}));
        END IF;
      END $$
    `);
  }

  private async addCheck(
    q: QueryRunner,
    table: string,
    name: string,
    expr: string,
  ): Promise<void> {
    await q.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = '${name}' AND conrelid = to_regclass('${table}')) THEN
          ALTER TABLE "${table}" ADD CONSTRAINT "${name}" CHECK (${expr});
        END IF;
      END $$
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_commission_ledger_movement_at"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_event_check" ON "refund_cases"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_no_truncate" ON "refund_cases"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_cases_guard" ON "refund_cases"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_no_truncate" ON "refund_case_events"`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_refund_case_events_append_only" ON "refund_case_events"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "refund_case_events"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "refund_cases"`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS refund_cases_event_check()`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS refund_cases_guard()`);
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS refund_case_events_insert_guard()`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS refund_case_events_case_check()`,
    );
    await queryRunner.query(
      `DROP FUNCTION IF EXISTS refund_case_events_append_only()`,
    );
  }
}
