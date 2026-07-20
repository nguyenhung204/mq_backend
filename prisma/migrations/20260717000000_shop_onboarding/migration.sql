-- Shop onboarding supplemental index (not expressible as a plain Prisma @@unique).
-- Partial unique: one PENDING/APPROVED shop per owner (PostgreSQL)
CREATE UNIQUE INDEX IF NOT EXISTS "Shop_owner_active_unique"
ON "Shop" ("ownerId")
WHERE status IN ('PENDING', 'APPROVED');
