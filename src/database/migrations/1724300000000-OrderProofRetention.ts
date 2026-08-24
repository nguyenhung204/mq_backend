import { MigrationInterface, QueryRunner } from 'typeorm';

export class OrderProofRetention1724300000000 implements MigrationInterface {
  name = 'OrderProofRetention1724300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "orders"
      ADD COLUMN IF NOT EXISTS "payment_proof_purged_at" TIMESTAMPTZ NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "rma_requests"
      ADD COLUMN IF NOT EXISTS "evidence_purged_count" INT NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      ALTER TABLE "rma_requests"
      ADD COLUMN IF NOT EXISTS "refund_proof_purged_at" TIMESTAMPTZ NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_proof_files" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "kind" varchar(32) NOT NULL,
        "order_id" uuid NOT NULL,
        "rma_id" uuid NULL,
        "url" varchar(2048) NOT NULL,
        "uploaded_at" TIMESTAMPTZ NOT NULL,
        "notice_30_at" TIMESTAMPTZ NULL,
        "notice_45_at" TIMESTAMPTZ NULL,
        "purged_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_order_proof_files" PRIMARY KEY ("id"),
        CONSTRAINT "uq_order_proof_files_url" UNIQUE ("url")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_proof_files_order_id" ON "order_proof_files" ("order_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_proof_files_rma_id" ON "order_proof_files" ("rma_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_proof_files_purge" ON "order_proof_files" ("purged_at", "uploaded_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_proof_files_notice30" ON "order_proof_files" ("notice_30_at", "uploaded_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_proof_files_notice45" ON "order_proof_files" ("notice_45_at", "uploaded_at")`,
    );

    await queryRunner.query(`
      INSERT INTO "order_proof_files" ("kind", "order_id", "rma_id", "url", "uploaded_at")
      SELECT 'PAYMENT', o.id, NULL, o.payment_proof_url,
        COALESCE(o.payment_proof_uploaded_at, o.created_at)
      FROM "orders" o
      WHERE o.payment_proof_url IS NOT NULL
        AND o.payment_proof_url <> ''
      ON CONFLICT ("url") DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "order_proof_files" ("kind", "order_id", "rma_id", "url", "uploaded_at")
      SELECT 'PAYMENT_HISTORY', o.id, NULL, e->>'url',
        COALESCE((e->>'uploadedAt')::timestamptz, o.created_at)
      FROM "orders" o
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.payment_proof_history, '[]'::jsonb)) e
      WHERE COALESCE(e->>'url', '') <> ''
      ON CONFLICT ("url") DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "order_proof_files" ("kind", "order_id", "rma_id", "url", "uploaded_at")
      SELECT 'RMA_EVIDENCE', r.order_id, r.id, u.url, r.created_at
      FROM "rma_requests" r
      CROSS JOIN LATERAL jsonb_array_elements_text(
        CASE
          WHEN r.evidence_urls IS NULL THEN '[]'::jsonb
          WHEN btrim(r.evidence_urls::text) IN ('', 'null') THEN '[]'::jsonb
          ELSE r.evidence_urls::text::jsonb
        END
      ) AS u(url)
      WHERE COALESCE(u.url, '') <> ''
      ON CONFLICT ("url") DO NOTHING
    `);

    await queryRunner.query(`
      INSERT INTO "order_proof_files" ("kind", "order_id", "rma_id", "url", "uploaded_at")
      SELECT 'RMA_REFUND', r.order_id, r.id, r.refund_proof_url,
        COALESCE(r.refund_proof_uploaded_at, r.created_at)
      FROM "rma_requests" r
      WHERE r.refund_proof_url IS NOT NULL
        AND r.refund_proof_url <> ''
      ON CONFLICT ("url") DO NOTHING
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "order_proof_files"`);
    await queryRunner.query(`
      ALTER TABLE "rma_requests"
      DROP COLUMN IF EXISTS "refund_proof_purged_at",
      DROP COLUMN IF EXISTS "evidence_purged_count"
    `);
    await queryRunner.query(`
      ALTER TABLE "orders"
      DROP COLUMN IF EXISTS "payment_proof_purged_at"
    `);
  }
}
