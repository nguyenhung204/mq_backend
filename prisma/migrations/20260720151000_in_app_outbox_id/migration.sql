-- Idempotent in-app rows per outbox (safe retries)

ALTER TABLE "InAppNotification" ADD COLUMN "outboxId" UUID;
ALTER TABLE "InAppNotificationArchive" ADD COLUMN "outboxId" UUID;

CREATE UNIQUE INDEX "InAppNotification_userId_outboxId_key" ON "InAppNotification"("userId", "outboxId");
