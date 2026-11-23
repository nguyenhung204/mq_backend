# Deployment — MQ Backend

## 1. Tổng quan

MQ Backend deploy dưới dạng Docker container, cùng với các service phụ thuộc:

```mermaid
graph LR
    subgraph Docker Compose
        BE[mq-backend:3000]
        PG[(PostgreSQL:5432)]
        RD[(Redis:6379)]
        MIO[(MinIO:9000)]
    end
    
    RP[Reverse Proxy<br>Caddy/Nginx] --> BE
    RP --> MIO
    BE --> PG
    BE --> RD
    BE --> MIO
```

---

## 2. Docker

### 2.1 Dockerfile

Backend sử dụng multi-stage build:

1. **Build stage**: Install deps + compile TypeScript → `dist/`
2. **Production stage**: Copy `dist/` + `node_modules` (production only)

### 2.2 Docker Compose — Development

```bash
# Khởi động toàn bộ stack (build from source)
docker compose up --build

# Chỉ infra (để dev local)
docker compose up -d postgres redis minio
# hoặc
pnpm infra:up
```

### 2.3 Docker Compose — Production

File `deploy/docker-compose.yml` dùng pre-built images:

```bash
cd deploy
cp .env.example .env
# Edit .env with production values
mkdir -p data/postgres data/redis data/minio
docker compose up -d
```

---

## 3. Environment Variables

### 3.1 Application

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `NODE_ENV` | Yes | development | Environment |
| `PORT` | No | 3000 | Server port |
| `DATABASE_URL` | Yes | — | PostgreSQL connection string |
| `REDIS_URL` | No | redis://localhost:6379 | Redis connection |
| `TYPEORM_SYNC` | No | false | Auto-sync schema (dev only!) |
| `LOG_LEVEL` | No | info | Pino log level |
| `CORS_ORIGINS` | No | http://localhost:3001 | Allowed origins (comma-separated) |
| `FRONTEND_URL` | No | http://localhost:3001 | Frontend URL (for email links) |

### 3.2 Authentication

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `JWT_ACCESS_SECRET` | Yes | — | Access token signing key |
| `JWT_REFRESH_SECRET` | Yes | — | Refresh token signing key |
| `JWT_ACCESS_TTL_SECONDS` | No | 900 | Access token lifetime |
| `JWT_REFRESH_TTL_SECONDS` | No | 604800 | Refresh token lifetime |
| `OTP_TTL_MINUTES` | No | 10 | OTP expiry |
| `OTP_LOG_PLAINTEXT` | No | 0 | Log OTP to console (dev) |
| `COOKIE_SECURE` | No | false | Set secure flag on cookies |

### 3.3 Storage (MinIO/S3)

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `STORAGE_PROVIDER` | No | minio | minio or s3 |
| `S3_ENDPOINT` | Yes | — | MinIO/S3 endpoint URL |
| `S3_ACCESS_KEY` | Yes | — | Access key |
| `S3_SECRET_KEY` | Yes | — | Secret key |
| `S3_REGION` | No | us-east-1 | Region |
| `S3_FORCE_PATH_STYLE` | No | true | Force path-style (MinIO) |
| `STORAGE_BUCKET` | No | mq-shopping | Bucket name |
| `STORAGE_PUBLIC_URL` | No | — | Public URL for assets |

### 3.4 Mail

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `MAIL_PROVIDER` | No | resend | Mail provider |
| `RESEND_API_KEY` | Conditional | — | API key (if provider=resend) |
| `MAIL_FROM` | No | MQ Shopping <noreply@localhost> | From address |

### 3.5 Finance

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `FINANCE_ENCRYPTION_KEY` | Yes (prod) | dev-fallback | 32-byte hex for AES-256-GCM |

### 3.6 MLM

| Variable | Required | Default | Mô tả |
|----------|----------|---------|--------|
| `MLM_RANK_QUALIFY_ORDER_STATUS` | No | DELIVERED | Status trigger rank qualification |

---

## 4. Infrastructure Services

### 4.1 PostgreSQL

| Config | Development | Production |
|--------|-------------|-----------|
| Version | 16-alpine | 16-alpine |
| Port | 5432 (exposed) | Internal only |
| Data | Docker volume | Bind mount `./data/postgres` |
| Init scripts | `deploy/initdb/*.sql` | Same |
| Healthcheck | pg_isready | pg_isready |

### 4.2 Redis

| Config | Development | Production |
|--------|-------------|-----------|
| Version | 7-alpine | 7-alpine |
| Port | 6379 (exposed) | 6380 → 6379 |
| Persistence | No | AOF + RDB (60s/1000 changes) |
| Data | Docker volume | Bind mount `./data/redis` |

**Dùng cho:**
- OTP storage (with TTL)
- JWT blacklist
- Idempotency cache
- BullMQ job queue
- Rate limit counter
- Maintenance mode flag

### 4.3 MinIO

| Config | Development | Production |
|--------|-------------|-----------|
| API Port | 9010 → 9000 | 9020 → 9000 |
| Console Port | 9011 → 9001 | 9021 → 9001 |
| Data | Docker volume | Bind mount `./data/minio` |
| Init | Manual | Auto via `mq-minio-init` container |

**Bucket**: `mq-shopping` (auto-created by init script)

---

## 5. Database Initialization

### 5.1 Init Scripts (Production)

Thứ tự chạy trong `deploy/initdb/`:

| # | File | Mô tả |
|---|------|--------|
| 00 | extensions.sql | PostgreSQL extensions (uuid-ossp, pgcrypto) |
| 01 | users_shops.sql | Users & shops tables |
| 02 | categories_products.sql | Categories & products |
| 03 | inventory.sql | Warehouse, inventory, stock ledger |
| 04 | orders.sql | Orders, items, status history |
| 05 | reviews.sql | Product reviews |
| 06 | wallet_finance.sql | Wallet, transactions, finance config |
| 07 | mlm_commission.sql | MLM closure, ranks, commission |
| 08 | marketing.sql | Promotions, banners, assets |
| 09 | notifications_misc.sql | Notifications + targets + receipts, backups, audit |
| 10 | seed.sql | Seed data |
| 11 | rbac.sql | RBAC permission overrides |

### 5.2 Seed Scripts

```bash
# Seed users (admin, demo users)
pnpm seed:users

# Seed demo data (products, categories, etc.)
pnpm seed:demo
```

Production deploy uses `mq-seed` container:
- Runs `seed-users.js` after DB is healthy
- Creates admin account with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`

---

## 6. Cron Jobs & Background Workers

### 6.1 Scheduled Tasks (in-process via @nestjs/schedule)

| Job | Schedule | Module | Mô tả |
|-----|----------|--------|--------|
| Monthly Commission | 1st of month, 00:00 | CommissionModule | Tính team commission (全勤獎/loyalty đã bỏ, CR 11/11 R1) |
| Rank Reconcile | Daily 02:00 | MlmModule | Kiểm tra & cập nhật rank |
| Expired Promotions | Daily 00:00 | MarketingModule | Chuyển promotion hết hạn → EXPIRED |

### 6.2 BullMQ Jobs (background queue)

| Queue | Job | Mô tả |
|-------|-----|--------|
| commission | referral-commission | Tính hoa hồng referral khi order delivered |
| notifications | send-notification | (legacy queue name; v1 sends in-process via NotificationCenter) |
| backups | create-backup | Tạo DB backup |

---

## 7. Health Check

```
GET /api/v1/health
```

Response: `{ "status": "ok", "timestamp": "..." }`

Dùng trong Docker healthcheck và load balancer probe.

---

## 8. Logging

### Pino Configuration

| Env | Format | Level |
|-----|--------|-------|
| development | Pretty print (pino-pretty) | debug |
| production | JSON | info (or per LOG_LEVEL) |

### Log Output

```json
{
  "level": 30,
  "time": 1234567890,
  "pid": 1,
  "hostname": "mq-backend",
  "req": { "method": "POST", "url": "/api/v1/orders/checkout" },
  "res": { "statusCode": 201 },
  "responseTime": 45,
  "msg": "request completed"
}
```

---

## 9. Production Deployment Checklist

| # | Step | Command/Action |
|---|------|----------------|
| 1 | Prepare `.env` | Copy `.env.example`, fill all REQUIRED vars (`NODE_ENV=production`) |
| 2 | Create data dirs | `mkdir -p data/postgres data/redis data/minio` |
| 3 | Set permissions | `sudo chown -R 1000:1000 data` |
| 4 | Pull images | `docker compose pull` |
| 5 | Start services | `docker compose up -d` |
| 6 | Seed initial auth & FX | `pnpm seed:users && pnpm seed:fx` |
| 7 | (Optional Staging/Demo) | `pnpm seed:mock-products` (bổ sung an toàn 117 sản phẩm cho 5 thị trường) |
| 8 | Verify health | `curl http://localhost:4000/api/v1/health` |
| 9 | Check logs | `docker logs mq-backend` |
| 10 | Setup reverse proxy | Caddy/Nginx → :4000 (BE), :4001 (FE) |
| 11 | Enable HTTPS | Via reverse proxy (Let's Encrypt) |

> [!CAUTION]
> **Quy định an toàn dữ liệu trên Production:**
> - **KHÔNG BAO GIỜ** chạy `pnpm seed:demo` trên Production (sẽ truncate các bảng và ghi đè dữ liệu test).
> - **KHÔNG BAO GIỜ** chạy `pnpm seed:mock-products --reset` trên Production (đã có Security Guard chặn tự động).
> - Khi cần cập nhật hoặc bổ sung danh mục sản phẩm mẫu trên Staging hoặc Production, chỉ sử dụng `pnpm seed:mock-products` (lệnh này là idempotent, an toàn tuyệt đối và không ảnh hưởng dữ liệu người dùng hay đơn hàng).

---

## 10. Scaling Notes

### Horizontal Scaling

- Backend stateless (JWT + Redis) → multiple instances behind load balancer
- Redis: shared instance or cluster
- MinIO: distributed mode cho HA
- PostgreSQL: read replicas cho heavy reads

### Vertical Considerations

- BullMQ workers có thể chạy process riêng
- Commission calculation CPU-intensive → dedicated worker recommended
- File upload → stream to MinIO, không buffer full file in memory

---

## 11. Backup Strategy

| Component | Method | Frequency |
|-----------|--------|-----------|
| PostgreSQL | pg_dump (via BackupsModule) | Daily / on-demand |
| Redis | RDB snapshot | Every 60s/1000 changes |
| MinIO | Object replication (optional) | — |
| Application | Docker image versioning | Per release |

Backups stored in MinIO bucket (configurable) hoặc local volume.

---

## 12. Monitoring (Recommended)

| Aspect | Tool | Mô tả |
|--------|------|--------|
| Application logs | Pino → stdout → Docker logs | JSON structured |
| Metrics | Prometheus (future) | Request count, latency |
| Alerts | — | Error rate spike, health check failure |
| DB | pgAdmin / CloudWatch | Connection pool, slow queries |
| Redis | redis-cli monitor | Memory usage, key count |

---

## 13. Phase 2 deploy notes and runbook

### Before / during deploy
- **TRUST_PROXY**: set to the number of reverse-proxy hops in front of the API (`1` for a single nginx/ALB). Default `false`. Without it every client shares one login-throttler bucket and audit IPs are the proxy's. Never `true`.
- **Index on `stock_ledger`**: migration `1724610000000` creates `uq_stock_ledger_slip_item_type` with a plain `CREATE UNIQUE INDEX` (cannot be `CONCURRENTLY` inside the migration transaction), which blocks writes to `stock_ledger` while it builds. Schedule the deploy off-peak. If duplicates exist the index is skipped with a `NOTICE` (check the migration log); resolve them manually and create the index later.
- **Wallet CHECK is `NOT VALID`** (`1724500000000`): it only guards new/updated rows. Check `SELECT id FROM wallets WHERE available_balance < 0 OR frozen_balance < 0;`, fix those rows, then run `ALTER TABLE wallets VALIDATE CONSTRAINT chk_wallets_balances_non_negative;` in a quiet window. Until then, any UPDATE (even of another column) on a legacy negative row is rejected.
- **MLM rank config (M5)**: `ensureSeeded` no longer re-syncs `global_fund_tier`, names or i18n names on existing databases. Compare `mlm_rank_configs.global_fund_tier` with `DEFAULT_RANK_CONFIGS` once before relying on GLOBAL commission distribution.
- `deploy/initdb` needs `order_refund_obligations` and the two indexes (see database-design.md section 5).

### Runbook: payouts stuck in PROCESSING / PAID_UNRECONCILED
Since Phase 3 use `POST /admin/wallet/payouts/:payoutId/resolve` (SUPER_ADMIN only; body `{ "outcome": "COMPLETED" | "FAILED", "gatewayRef"?: string, "note": string }`). Funds stay frozen in the user's wallet until a human resolves the row. The endpoint locks the row, moves the frozen funds in the same transaction, audits `admin.wallet.payout.resolve` (kept 365 days), notifies the owner and payout staff, and is idempotent (same outcome again = no-op; opposite outcome after resolution = 409).
1. Find them: `GET /admin/wallet/payouts?status=PROCESSING` and `?status=PAID_UNRECONCILED` (or `SELECT id, user_id, amount, fiat_amount, status, gateway_ref, processed_at FROM payout_requests WHERE status IN ('PROCESSING','PAID_UNRECONCILED') ORDER BY processed_at;`; audit action `admin.wallet.payout.unreconciled`; staff were notified).
2. **Decide whether the money left**: check the gateway/bank dashboard for the payout id (`payout_requests.id` is the idempotency key) and `gateway_ref`. Write down what you checked: it goes in `note`.
3. **Money left** (PAID_UNRECONCILED, or PROCESSING with a bank debit): `outcome: "COMPLETED"`. FAILED is refused with 409 `PAYOUT_PAID_CANNOT_FAIL` for any row that is PAID_UNRECONCILED or already carries a gateway reference (the bank paid, FAILED would also return the points). Resolve PROCESSING rows only after the original `process` call has finished or timed out; a late gateway success after a manual resolve is flagged (`admin.wallet.payout.paid_after_manual_resolve`) and never changes the wallet again. PROCESSING rows have no gateway reference yet, so `gatewayRef` is required for them; PAID_UNRECONCILED rows keep theirs unless you send a corrected one. Never use FAILED here: the user was already paid.
4. **Money did NOT leave** (PROCESSING row without a gateway reference): `outcome: "FAILED"` is refused with 409 `PAYOUT_SENT_TO_BANK_CANNOT_FAIL` (a PROCESSING order may be at the bank or the call may still be running). Follow the procedure in the section "Payout sent to the bank cannot be marked FAILED" below. Do not set the row back to `APPROVED` (that makes it re-payable).
5. Verify the wallet: COMPLETED reduces `frozen_balance` by the amount, FAILED (only reachable for a request that was never sent to the bank: `reject` of a PENDING request, or the gateway answering a definite failure inside `process`) moves the amount from `frozen_balance` to `available_balance`; `available + frozen` only changes for COMPLETED. Check the matching `wallet_transactions` row (`ref_type='payout_request'`).
6. Manual SQL is a last resort and is NOT a way to close a `PROCESSING` payout as FAILED while the bank may still pay: for that case follow ONLY the section "Payout sent to the bank cannot be marked FAILED" below (bank confirmation in writing, instances stopped, four eyes). For other rows (endpoint unavailable): same effect inside one transaction with the row locked (`SELECT ... FOR UPDATE`), the wallet transaction row written with the real balances after the move (see step 3 of that section), plus an audit note.

## 14. Phase 3 deploy notes

- **New env vars**: `AUDIT_MONEY_RETENTION_DAYS` (default 365, minimum 90), `CSRF_ORIGIN_CHECK` (default on when `NODE_ENV=production`; `false` disables; `log` = log-only rollout mode: would-be rejections are logged with the path and the request goes through, enable it for one release before enforcing). With the check on, `CORS_ORIGINS` must list every browser origin that calls the API with cookies, including the API's own origin if Swagger UI is used with cookies (no same-host shortcut). `AUDIT_MONEY_RETENTION_DAYS` must be an integer 90-36500; otherwise 365 is used and a warning is logged. The API refuses to boot if the `FINANCE_ENCRYPTION_KEY` self-test fails.
- **Migrations** (additive, idempotent, auto-run): `1724620000000` (two nullable columns on `rma_requests`), `1724630000000` (table `wash_trading_flags`). `deploy/initdb` must be updated to match.
- **bank_info encryption**: `FINANCE_ENCRYPTION_KEY` must be set and stable before deploy (production already requires it). New and edited bank info is written encrypted; legacy plaintext rows stay readable. Do not roll the key without a re-encrypt plan. Rolling the code back after encrypted rows exist makes those rows unreadable by the old code: keep the new code, or decrypt first.
- **Maintenance flag**: if a backup is killed, writes resume by themselves within 120 s (previously the key stayed forever).
- **Backups (X-06)**: `pg_dump` receives no DB URL in argv; the worker parses `DATABASE_URL` into `PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE/PGSSLMODE/PGSSLROOTCERT/...` for the child (plus `PATH`, nothing else inherited). Supported URL parameters: `sslmode`, `ssl=true` (-> `require`), `sslrootcert`, `sslcert`, `sslkey`, `connect_timeout`, `host`, `port`, `user`, `password`, `dbname`; IPv6 hosts and `postgres://u:p@/db?host=/socket` are handled. Any other parameter, an unparsable URL or a non-postgres scheme fails the backup with a generic error that never contains the URL. The zip is hashed and uploaded from a temp file as a stream with its length (never held in RAM). Size cap `BACKUP_MAX_BYTES` (positive integer, default 20 GiB; an invalid value logs a warning and uses the default): the dump file is measured every 2 s while `pg_dump` runs and the child is killed when it passes the cap (overshoot is at most 2 s of write throughput), and the finished dump and archive are checked again. The temp dir is created with `mkdtemp` under the OS temp dir (mode 0700, owner and mode verified), removed in `finally`, and the upload read stream is destroyed even when the upload rejects (the AWS SDK cannot retry a consumed stream: a failed upload fails the job and must be re-queued). `backups.error` (visible to admins) holds only a generic stage message such as "pg_dump failed (details are in the server log)"; the real error (host, user from `pg_dump` stderr) stays in the server log. The maintenance flag keeps its 120 s TTL and 30 s heartbeat. The worker needs temp space of roughly dump + zip.
- **CI**: the workflow starts a `postgres:16-alpine` service and sets `TEST_DB_URL`, so the DB-gated specs run on every push (see testing.md).

## 15. CR 11/11 phase A deploy notes

### R1: 全勤獎 (LOYALTY) removed
Code, API (`GET /admin/mlm/commissions/loyalty-history/:userId` is gone; the `loyalty` block is gone from `GET /admin/mlm/commissions/report` and `credited.loyalty*` / `pending.loyalty*` from the monthly overview), notification type `COMMISSION_LOYALTY_CREDITED` and the monthly job step are removed. **No data was deleted and no column was dropped.** Historical `commission_ledger` rows with `type = 'LOYALTY'` and `wallet_transactions` rows with `reason = 'LOYALTY'` stay readable; a historical PENDING LOYALTY row can still be flushed when the payout hold is released (it is credited with reason `LOYALTY` and a generic commission notification).

Optional cleanup SQL (NOT run by any migration; run by hand only after taking a backup, and only if the owner confirms the LOYALTY rows are test data):

```sql
-- inspect first
SELECT status, count(*), sum(payout_amount) FROM commission_ledger WHERE type = 'LOYALTY' GROUP BY status;
-- reset the unused streak columns (harmless, optional)
UPDATE users SET consecutive_qualifying_months = 0, last_loyalty_qualified_month = NULL
 WHERE consecutive_qualifying_months <> 0 OR last_loyalty_qualified_month IS NOT NULL;
-- destructive (irreversible): only for test databases
-- DELETE FROM commission_ledger WHERE type = 'LOYALTY' AND status <> 'CREDITED';
```

### R2a / R4 / R5 / R6 / R7 deploy notes

- **Migrations (additive, idempotent, auto-run, `down()` provided)**: `1724700000000-SystemSettings` (tables `system_settings`, `system_settings_history`, function `system_settings_history_append_only()` + trigger), `1724710000000-ProofRetentionAnniversary` (`order_proof_files.notice_before_30d_at`, `notice_before_15d_at`), `1724720000000-StaleBillReminder` (`orders.stale_bill_reminded_on date NULL`, metadata-only), `1724730000000-BackupScheduled` (`backups.scheduled boolean NOT NULL DEFAULT false`, `backups.pruned_at`). **`deploy/initdb` must be updated by hand to match** (not done by this job).
- **New env var**: `BACKUP_DAILY_ENABLED` (default false; true/1/on/yes enable). Listed in `.env.example`, also the already existing `BACKUP_MAX_BYTES`.
- **Settings defaults**: nothing is seeded. Until an admin writes them: `proofStaleAutoCancelDays` null (no auto-cancel), `dividendEditWindowDays` null (read as 0), slot caps null (no cap).
- **Cron jobs added**: `stale-bill-orders` 09:00 Asia/Taipei (reminders always on; auto-cancel only if the setting is set), `backup-daily` 23:00 Asia/Taipei (only if `BACKUP_DAILY_ENABLED`). `order-proof-retention` (03:00) now purges payment bills 1 year after completion.
- **Storage cost of daily backups**: up to 7 scheduled full backups plus all manual ones are stored in object storage (about 7 x the zipped dump size), and each run needs temp space of about dump + zip under `/tmp` (the worker also freezes writes with the maintenance flag while the dump runs, 23:00 Taipei is the low-traffic slot). Size `BACKUP_MAX_BYTES` and the bucket accordingly; manual backups are not pruned and must be cleaned by hand.
- **Proof retention behaviour change**: payment bills of orders that are not DELIVERED are no longer deleted at all, and delivered orders keep them 1 year. Bills that the old 60-day rule already deleted are gone for good.
- **LOYALTY cleanup SQL**: see section 15 above (not run).

### R2b-e / R3 (phase A2) deploy notes

- **Migrations (additive, idempotent, auto-run, `down()` provided)**: `1724740000000-DividendRates` (`dividend_rates` + guard trigger), `1724750000000-DividendSlots` (`dividend_slot_entries` + append-only trigger). **`deploy/initdb` must be updated by hand to match** (not done by this job).
- Migration `1724760000000-AppendOnlyTruncateGuard` (statement-level BEFORE TRUNCATE triggers on `system_settings_history`, `dividend_rates`, `dividend_slot_entries`; function `append_only_truncate_guard()`); `deploy/initdb` needs the same.
- Migration `1724770000000-PaymentReuploadedAt` (`orders.payment_reuploaded_at timestamptz NULL`, metadata-only); `deploy/initdb` needs the column.
  - **Run it in a quiet moment.** `ALTER TABLE orders ADD COLUMN` needs a brief ACCESS EXCLUSIVE lock; it is metadata-only (no rewrite) but it waits behind open transactions on `orders` (long-running reads or an idle-in-transaction session), and every other query on `orders` queues behind it while it waits. Check `pg_stat_activity` for old transactions first.
  - **Backfill BEFORE enabling `proofStaleAutoCancelDays`** (F20). Orders whose bill was rejected by staff (admin/CS) and re-uploaded by the buyer BEFORE this migration have `payment_reuploaded_at = NULL` and `payment_reject_count = 0`, so their stale-bill clock is still the first proof and a re-uploaded bill could be auto-cancelled at once. Run once (idempotent, touches only PENDING orders with a bill that carries a history of rejection and no marker):
    ```sql
    UPDATE orders
       SET payment_reuploaded_at = payment_proof_uploaded_at
     WHERE status = 'PENDING'
       AND payment_reuploaded_at IS NULL
       AND payment_proof_uploaded_at IS NOT NULL
       AND payment_first_proof_at IS NOT NULL
       AND payment_proof_uploaded_at > payment_first_proof_at
       AND payment_reject_count = 0
       AND EXISTS (
         SELECT 1 FROM jsonb_array_elements(payment_proof_history) e
          WHERE COALESCE(e->>'rejectedReason', '') <> ''
       );
    ```
    (`payment_proof_history` holds the replaced bills with their `rejectedReason`. Inspect with a `SELECT count(*)` first. Orders rejected by the seller are already covered by the `payment_reject_count > 0` fallback.)- New optional env var `BACKUP_RUNNING_TIMEOUT_HOURS` (number >= 1, default 6; anything else logs one warning and uses 6): a QUEUED/RUNNING backup older than this is marked FAILED by an atomic conditional UPDATE (a backup that finished meanwhile is never overwritten; a reaped worker cannot revive its row and deletes the object it uploaded) (audit `admin.backup.stale_marked_failed`, warn) and stops blocking new backups.
- No other new env var. Nothing seeded: the default rate (10%) is implicit; slots start empty, so every quarter report shows fund 0 until an admin allocates slots.
- Nothing pays out: the dividend module only previews. No cron.
- Order of use: set `dividendEditWindowDays` (and the slot caps if any) in `/admin/settings`, allocate slots, then read `/admin/dividend/quarters/:quarter/report`.

## 16. CR C1 deploy notes

- Migrations (additive, run automatically with the others): `1724780000000-OrderPaidAtHistory` (new table + triggers), `1724790000000-OrderRefundCommissionState` (two `orders` columns, metadata-only). `deploy/initdb` needs `order_paid_at_history`, `orders.sales_eligible_before_refund_at`, `orders.commission_refund_applied_cents`.
- The first hourly sweep after deploy looks at every order whose completed refunds are above `commission_refund_applied_cents` (0 for all existing rows): fully refunded legacy orders have their REFERRAL rows already VOID and no remembered period (TEAM/GLOBAL untouched); a legacy PARTIAL refund (only exists if Phase A partial refunds were used in production) WOULD now be reversed in proportion on the first sweep. Check `SELECT count(*) FROM rma_requests r JOIN orders o ON o.id=r.order_id WHERE r.status='COMPLETED' AND o.status='DELIVERED'` before deploy; if it is not 0, decide first. The sweep also reverses legacy FULLY refunded orders whose REFERRAL row is still active (the old one-shot listener only retried shortfalls): `SELECT count(*) FROM orders o JOIN commission_ledger c ON c.source_order_id=o.id WHERE o.status='REFUNDED' AND c.status IN ('CREDITED','PENDING')`; that is money moving at deploy time, review the rows first.
- Payment-proof retention is now 2 years (C1-5): nothing is purged earlier than before, but bills of CANCELLED / REFUNDED / REFUND_APPROVED orders that used to go after 60 days now stay 2 years. The 15-day notice is no longer sent.
- Settings defaults: `maxSlotsPerAccount` is 100 from now on when nothing is stored (set an explicit null to remove the cap); `taxEnabled` false, `taxRatePercent` 0.
- No new env vars. Stale-bill email uses the existing MailModule and `FRONTEND_URL`.
- Restoring yesterday's backup (Q18) is unchanged: restore into a scratch database, verify, then follow section 13's runbook.
- DEV databases only: migration 1724790000000 was extended several times after it was first written (columns on `orders`, the table `commission_base_orders` with its append-only triggers, the index `idx_commission_ledger_base_run`). A dev DB that already ran an earlier version must **revert and re-run migration 1724790000000** (it is idempotent: every statement is IF NOT EXISTS / CREATE OR REPLACE and down drops only its own objects) or be recreated; do not patch it by hand. Nothing was deployed with an earlier version.
- Known cost of the TEAM/GLOBAL clawback (measured, not a defect): every (pooled row, refunded order) pair is one transaction + row lock, about 2-3 ms. A quarter with 300 GLOBAL rows and 300 refunded orders is 90,000 pairs, about 259 s of sweep time (150 x 150 = 22,500 pairs: 44 s). Already applied pairs are skipped without a lock (4.8 s for a repeated pass), and an order only touches rows of runs that counted it. The sweep handles 200 orders per hourly run, so a very large quarterly refund wave drains over several hours; money safety does not depend on it (concurrent sweeps are safe). A batched path (one transaction per order across its rows) was not built: it would widen the lock footprint of the money path for a purely operational gain.
- `commission_base_orders` is append-only and has no retention: about 185 bytes per counted order per run (40,000 orders = 7.4 MB); a failed or re-run job can leave an unreferenced run (quarterly runs are only taken while a tier is still unsettled; monthly runs are all-or-nothing but a re-run adds a set).

## 17. CR C2 deploy notes (refund cases, accounting export)

- Migration `1724800000000-RefundCases`: tables `refund_cases`, `refund_case_events`, append-only / guard triggers and a deferred constraint trigger (a status without its event cannot commit). Additive and idempotent. A dev DB that TypeORM synchronize built first still gets the triggers and CHECK constraints from the migration. `deploy/initdb` needs the two tables if it is used instead of migrations.
- No backfill: cases exist from deploy onwards. Open `order_refund_obligations` created earlier have no case.
- Env: `ACCOUNTING_EXPORT_MAX_ROWS` (optional, default 100000). Setting `refundOverdueDays` (SUPER_ADMIN, default off).
- New permissions need no data migration (defaults in the matrix): RESPOND_REFUND_CASE, VIEW_REFUND_CASES, OVERRIDE_REFUND_CASE, EXPORT_ACCOUNTING.


## 18. CR C3a deploy notes (country regions)

- Migration `1724810000000-CountryRegions`: table `regions` (seeded TW, VN, MY, SG), `users.region_code` (default TW), `orders.region_code` (existing rows backfilled TW, then NO default: every order-creation path must set it), `quarterly_rank_snapshots.region_code`, FKs to `regions`, trigger `trg_orders_region_immutable`. Additive and idempotent, with `down`.
- Dev databases (`TYPEORM_SYNC=true`, which runs `synchronize()` BEFORE the migrations): `orders.region_code` is NOT NULL with no default (on purpose, so a forgotten order path fails), so the plain sync cannot add it to a table that already holds orders. `app.module` therefore runs `src/database/region-sync-guard.ts` around the sync: before it, the (idempotent) migration is applied when `orders` exists without `region_code` (existing orders get TW); after it, the migration is applied again to put back the three foreign keys the sync drops (the entities carry no relation to `regions`). The CHECK on `regions.code`, the PK name and `idx_orders_region_code` are declared on the entities and survive the sync. `pnpm db:sync` (sync-schema.ts) does NOT run the guards: on a populated database start the app once with `TYPEORM_SYNC=true`, or run the migrations first, or recreate the dev database.
- The migration is also safe on a database the sync touched first: it renames a TypeORM-named primary key to `pk_regions` and adds the CHECK, the FKs and the index when missing.
- Production (`TYPEORM_SYNC` off): the migration runs once, normally. `deploy/initdb` does not include these objects.
- No new env vars, no new permissions.

## 19. CR C4 deploy notes (sub-accounts)

- Migration `1724820000000-SubAccounts`: `users.parent_account_id`, `users.root_account_id` (nullable, filled by a BEFORE INSERT trigger, legacy rows backfilled to themselves), `users.sub_account_count` (default 0, CHECK >= 0), self FKs, CHECK parent <> self, immutability trigger, table `sub_account_invites` (token hash only). Additive, idempotent, with `down`.
- A dev database that synchronised the entities has the columns without the FKs / triggers: run the migration (safe to repeat) or start once with `TYPEORM_SYNC=true` (re-applies it after the sync). `pnpm db:sync` does not run the guard.
- New permissions need no data migration: CREATE_SUB_ACCOUNT, VIEW_SUB_ACCOUNTS (BUYER, SELLER = SELF), CREATE_SUB_ACCOUNT_FOR (ADMIN, SUPER_ADMIN). New settings `maxSubAccountsPerAccount` (100), `maxSubAccountDepth` (20), `subAccountCreationsPerHour` (30, Redis counter per actor and clock hour). No new env vars. New status `users.status = 'PENDING_ACTIVATION'` (plain varchar, no migration). Cron `SubAccountClaimExpiryJob` (hourly, advisory-locked, idempotent) releases unclaimed sub-accounts older than 7 days. An owner's delete / suspend revokes his open invite links.
- Consistency check (read-only, empty result = consistent): `checkSubAccountConsistency(dataSource)` in `src/modules/sub-accounts/sub-accounts-consistency.ts`, or paste the queries of `SUB_ACCOUNT_CONSISTENCY_CHECKS` into psql (counter vs real children, referrer = owner, root = recursive oracle, unreachable accounts, closure = referrer chain; the last one also reports the known leftovers of a deleted user's ordinary downline).
- Cron cost: the rank-reconcile, monthly TEAM and PV snapshot jobs load every user; each sub-account is a user, so 100 sub-accounts per account multiply their input (numbers in the C4 build report). `deploy/initdb` does not include the new objects.

## 20. CR C5 deploy notes (automatic dividend credit)

- Migration `1724830000000-DividendSettlements`: two new tables with guard triggers (additive, idempotent, has down). With `TYPEORM_SYNC=true` the sync guard re-applies it after the entity sync.
- New hourly job (`dividend-auto-credit`, minute 11, `SETTLEMENT_IANA_TZ`). It is a no-op until BOTH settings are set.
- **WARNING: do not turn `dividendAutoCreditEnabled` on in a real environment until the client has answered Q1 (dividend in parallel with or replacing the GLOBAL fund) and C3b (per-region dividend).** The dividend is one global pool across regions today. Set `dividendAutoCreditFromQuarter` FIRST (the first quarter that has NOT been paid by hand), check `GET /admin/dividend/settlements` (`meta.autoCredit.armed`), and only then switch on. With the first quarter empty nothing is settled even if the switch is on.
- Settlements cannot be undone from the application (no delete, no clawback); a wrong first quarter can be raised again to stop further settlement, which leaves a running settlement RUNNING until it is lowered back.

### C5 operations notes (fix round 2)

- **The guards are triggers, not permissions.** Database triggers do not bind the table owner or a superuser (`ALTER TABLE ... DISABLE TRIGGER`, `session_replication_role = replica`). The application connects as a normal role; keep the owner/superuser credentials out of the application and audit their use.
- **Never run `down()` of migration 1724830000000 in production:** it DROPs `dividend_settlement_items` and `dividend_settlements`, i.e. the record of what was credited. Wallet transactions stay, the link to them does not.
- **Stuck account** (alert "Dividend settlement blocked", reason ITEM_STUCK): one account failed 5 runs in a row. The settlement stays RUNNING and is retried every hour; `GET /admin/dividend/settlements/:quarter?status=PENDING` shows `attempts` and `lastError` per item and `counts.failing`. Fix the cause (for example the wallet row); the next run pays it and closes the quarter. Nothing needs to be reset.
- **Unusable fx rate** (reason FX_STALE / FX_MISSING_OR_INVALID): the snapshot is refused (nothing is written) when the TWD to USD rate is missing, invalid or older than 7 days at the snapshot instant. Set a fresh rate (finance / fx screen); the next hourly run settles. The alert is raised once per quarter per Asia/Taipei day. Not built: a check of the new rate against the previous quarter's rate (open point, same trust level as the commission path).
- **Arming is audited:** `admin.dividend.settlement.armed` (switch on and first quarter set; actor, first quarter, quarters that become eligible) and `admin.dividend.settlement.disarmed`. No second approver (client rule: Super Admin has full authority, self-approval allowed, audit trail).
- **Recovering a FAILED settlement** (the books did not balance; `status = FAILED`, `meta.failedReason`, an admin alert was sent, nothing further is credited, the cron and the run route refuse it with `DIVIDEND_SETTLEMENT_FAILED`). A FAILED row cannot be re-snapshotted by the application: `quarter` is UNIQUE and the snapshot is immutable on purpose, so the evidence is kept. To settle the quarter anyway, a DBA does this ONCE, as the table owner, in one transaction, and only if NO item is CREDITED (otherwise wallets were already credited and the right fix is a manual wallet adjustment per account, never a re-run):
  1. Inspect: `SELECT * FROM dividend_settlements WHERE quarter = '2026Q3';` and `SELECT status, count(*), sum(amount_twd_cents) FROM dividend_settlement_items WHERE quarter = '2026Q3' GROUP BY 1;` compare `pool_cents - remainder_cents` with the item sum; find the cause (a corrupted row, a report bug).
  2. Check `SELECT count(*) FROM dividend_settlement_items WHERE quarter='2026Q3' AND status='CREDITED';` must be 0.
  3. `BEGIN; CREATE TABLE dividend_failed_2026q3_settlements AS SELECT * FROM dividend_settlements WHERE quarter='2026Q3'; CREATE TABLE dividend_failed_2026q3_items AS SELECT * FROM dividend_settlement_items WHERE quarter='2026Q3'; ALTER TABLE dividend_settlement_items DISABLE TRIGGER USER; ALTER TABLE dividend_settlements DISABLE TRIGGER USER; DELETE FROM dividend_settlement_items WHERE quarter='2026Q3'; DELETE FROM dividend_settlements WHERE quarter='2026Q3'; ALTER TABLE dividend_settlements ENABLE TRIGGER USER; ALTER TABLE dividend_settlement_items ENABLE TRIGGER USER; INSERT INTO audit_logs (level, action, outcome, resource_type, resource_id, reason) VALUES ('warn', 'admin.dividend.settlement.manual_reset', 'success', 'dividend_settlement', '2026Q3', '<ticket and why>'); COMMIT;` (the triggers are re-enabled before COMMIT; the backup tables keep the evidence).
  4. The next hourly run (or the run route) takes a new snapshot of the quarter from the then-current report.

### Settlement batch stuck in RUNNING (monthly and quarterly GLOBAL)

- **Symptom:** a run (cron or admin route) answers `409 BATCH_ALREADY_RUNNING` with the period in the message. The batch row in `settlement_batches` is `RUNNING`: either another run is really in progress, or the process that started it died (kill, OOM, deploy) and nobody moved the row. The application never releases a RUNNING batch by itself on purpose: a slow but alive run that is released by a timer could be paid twice by a second run.
- **Safe condition (all must hold before changing anything):** you are sure no process is still running that job for this period. Concretely: every API instance and worker that could run the cron or the admin route has been restarted or stopped since the batch's `locked_at` (or the crash is confirmed in the logs), and `SELECT pid, state, query FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle' AND query ILIKE '%commission_ledger%';` shows nothing from the application (without `pid <> pg_backend_pid()` this query always matches your own session). This query is only supporting evidence: a connection between two statements is `idle` and does not show, so the restart/stop of every instance is the real condition. An old `locked_at` alone is NOT proof: a long run is possible. A second person confirms the condition before the release (four eyes).
- **Check:** `SELECT id, policy_key, period_year_month, status, locked_at, meta FROM settlement_batches WHERE status = 'RUNNING';` and what was already written: `SELECT type, count(*), sum(payout_amount) FROM commission_ledger WHERE period_year_month = '2026Q3' GROUP BY 1;` (quarterly rows carry the quarter key, monthly rows the month). A partly paid period is finished by the re-run: each payment has an idempotency key, nothing is paid twice.
- **Release:** one statement, scoped to the row you checked, in a transaction with the audit line:
  `BEGIN; UPDATE settlement_batches SET status = 'FAILED', updated_at = now() WHERE id = '<batch id>' AND status = 'RUNNING' AND locked_at = '<locked_at you saw in the Check query>'; INSERT INTO audit_logs (level, action, outcome, actor_email, resource_type, resource_id, reason, before_json) VALUES ('warn', 'admin.settlement_batch.manual_release', 'success', '<your email>', 'period', '2026Q3', '<ticket, why, name of the second person who confirmed>', '{"batchId":"<batch id>","status":"RUNNING","lockedAt":"<locked_at>"}'::jsonb); COMMIT;` (the UPDATE must report 1 row; if it reports 0 the batch moved meanwhile, stop and re-check). The `meta` of the batch is not touched: the late-capture mark and the error stay as evidence. Do not run this with a database role that can also edit `commission_ledger` or wallet tables; use a narrow role for the release.
- **Then re-run** the period through the normal route (a quarter without a rank snapshot still needs `acceptCurrentRanks=true`, and the late-capture mark is kept). The first run after the release resumes the period; a further run answers `SKIPPED_ALREADY_COMPLETED`.


### Payout sent to the bank cannot be marked FAILED (409 `PAYOUT_SENT_TO_BANK_CANNOT_FAIL`)

- **Symptom:** `POST /admin/wallet/payouts/:payoutId/resolve` with `outcome: "FAILED"` answers `409 PAYOUT_SENT_TO_BANK_CANNOT_FAIL`. The payout is `PROCESSING`: `process` claimed it and the order may already be at the bank (or the call is still running, or it ended with an unknown outcome such as a timeout). Marking it FAILED would return the points to the member while the bank may still pay: the member would get both. Rows that already carry a gateway reference, or are `PAID_UNRECONCILED`, answer `409 PAYOUT_PAID_CANNOT_FAIL` instead (same rule, older code). Funds stay frozen; nothing was changed by the refused call.
- **Step 1, accountant: reconcile with the bank.** Look up the payout id (`payout_requests.id` is the idempotency key) and the amount/account in the bank or gateway dashboard. Write down what you checked (ticket, screen, time). Do not retry `process` and do not click FAILED again.
- **Step 2a, the bank PAID:** `POST .../resolve` with `outcome: "COMPLETED"`, `gatewayRef` = the bank reference, `note` = what you checked. Frozen points are completed once; repeating the call is a no-op. If the original `process` call finishes later it is flagged `admin.wallet.payout.paid_after_manual_resolve` and does not move the wallet again.
- **Step 2b, the bank confirms NOTHING was sent** (there is no API for this on purpose: no override flag exists, because a "force" option reopens the double payment). An engineer, with a second person confirming, does it by SQL. Conditions, all required: the bank has confirmed in writing that no transfer exists for this payout id, and every API instance that could have run `process` for it has finished or been restarted (a still-running call could pay later). One transaction:
  1. `BEGIN; SELECT id, user_id, amount, status, gateway_ref FROM payout_requests WHERE id = '<payout id>' FOR UPDATE;` the row must be `PROCESSING` with `gateway_ref` NULL.
  2. `UPDATE payout_requests SET status = 'PAY_FAILED', rejection_reason = 'The bank transfer could not be completed. Your points were returned to your available balance.', processed_at = now(), processed_by_user_id = '<your user id>', updated_at = now() WHERE id = '<payout id>' AND status = 'PROCESSING' AND gateway_ref IS NULL;` must report 1 row, otherwise `ROLLBACK` and re-check. (Check the exact public text in `PAY_FAILED_PUBLIC_REASON`, wallet-payout.service.ts.)
  3. Move the funds AND write the matching ledger row in ONE statement, so the balances stored on the new row are the real balances after the move (never copy another row: its `available_after`/`frozen_after` belong to another moment and would break the ledger check):
     `WITH w AS (UPDATE wallets SET frozen_balance = frozen_balance - <amount>, available_balance = available_balance + <amount>, updated_at = now() WHERE user_id = '<user id>' AND frozen_balance >= <amount> RETURNING id, user_id, available_balance, frozen_balance) INSERT INTO wallet_transactions (id, wallet_id, user_id, direction, reason, amount, available_after, frozen_after, ref_type, ref_id, meta, created_at) SELECT gen_random_uuid(), w.id, w.user_id, 'IN', 'WITHDRAW_RELEASE', <amount>, w.available_balance, w.frozen_balance, 'payout_request', '<payout id>', '{"manual":true}'::jsonb, now() FROM w;` must report `INSERT 0 1`; if it reports `INSERT 0 0` the wallet did not have `<amount>` frozen: `ROLLBACK` and stop. `<amount>` is the `amount` read in step 1 (same value, 2 decimals). `direction` is `IN` because released points return to the available balance (same as `releaseFrozen` in wallet-ledger.service.ts).
  4. `INSERT INTO audit_logs (level, action, outcome, actor_id, actor_email, resource_type, resource_id, reason, before_json) VALUES ('warn', 'admin.wallet.payout.manual_release', 'success', '<your user id>', '<your email>', 'payout_request', '<payout id>', '<ticket, bank confirmation, name of the second person>', '{"status":"PROCESSING","amount":"<amount>","userId":"<user id>"}'::jsonb); COMMIT;` (the audit table is not append-only at the database level: the second person re-reads the row right after the COMMIT and signs the ticket).
  5. Verify: `available + frozen` of the wallet is unchanged; the payout is `PAY_FAILED`; exactly one new `WITHDRAW_RELEASE` row for the payout whose `available_after` and `frozen_after` equal the current `available_balance` and `frozen_balance` of the wallet (`SELECT t.available_after, t.frozen_after, w.available_balance, w.frozen_balance FROM wallet_transactions t JOIN wallets w ON w.id = t.wallet_id WHERE t.ref_id = '<payout id>' AND t.reason = 'WITHDRAW_RELEASE'`).
- **Limit:** a `PROCESSING` row cannot be closed as FAILED through the application at all. This is the owner decision of 2026-11-23 (reconcile first). The legitimate FAILED exits that remain are the unsent ones: `reject` of a PENDING request, and the gateway answering a definite failure inside `process` (it releases the points itself and sets `PAY_FAILED`).
- **Residual risk (read before doing 2b):** if `process` is still hanging at the gateway when the row is released by SQL and the bank pays later, the member keeps the returned points AND receives the bank transfer; the application only flags it (`admin.wallet.payout.paid_after_manual_resolve`) and does not move the wallet again. The only protection is the written conditions above (bank confirmation, every instance stopped, four eyes). When the real gateway is connected it must be able to cancel by idempotency key and be queried for the payout id.

---

## 21. Danh sách bảng, cột, trigger, chỉ mục mới cần bổ sung vào `deploy/initdb/`

Thư mục `deploy/initdb/` hiện dừng ở mốc trước các migration `1724100000000..1724830000000`. Nếu triển khai bằng `deploy/initdb/` thay vì chạy TypeORM migrations, cần bổ sung đầy đủ các đối tượng sau (theo đúng thứ tự phụ thuộc migration):

### 21.1 Bảng mới (`CREATE TABLE`)
| Bảng | Migration nguồn | Ghi chú |
|---|---|---|
| `order_proof_files` | `1724300000000-OrderProofRetention` (+ `1724710000000`) | Lưu vòng đời biên lai, hạn giữ 2 năm và lịch nhắc 30 ngày (`notice_before_30d_at`, `notice_before_15d_at`) |
| `notification_targets` | `1724400000000-NotificationCenter` | Đích gửi thông báo theo nhóm/shop/role |
| `notification_users` | `1724400000000-NotificationCenter` | Trạng thái đọc/xóa từng người nhận thông báo |
| `order_refund_obligations` | `1724600000000-OrderRefundObligations` | Nghĩa vụ hoàn tiền đơn hàng |
| `wash_trading_flags` | `1724630000000-WashTradingFlags` | Cờ cảnh báo tự mua tự bán (wash trading) |
| `system_settings` | `1724700000000-SystemSettings` | Cấu hình hệ thống (`taxEnabled`, `taxRatePercent`, `dividendAutoCreditEnabled`, `dividendAutoCreditFromQuarter`, v.v.) |
| `system_settings_history` | `1724700000000-SystemSettings` | Lịch sử đổi cài đặt kèm lý do (append-only) |
| `dividend_rates` | `1724740000000-DividendRates` | Lịch sử tỷ lệ chia cổ tức theo ngày hiệu lực |
| `dividend_slot_entries` | `1724750000000-DividendSlots` | Sổ cái cấp/chuyển suất cổ tức (append-only) |
| `order_paid_at_history` | `1724780000000-OrderPaidAtHistory` | Lịch sử SUPER_ADMIN sửa ngày thanh toán đơn |
| `commission_base_orders` | `1724790000000-OrderRefundCommissionState` | Ảnh chụp tập đơn gốc tính TEAM/GLOBAL phục vụ thu hồi C1 |
| `refund_cases` | `1724800000000-RefundCases` | Ca hoàn tiền C2 (`OPEN`, `SELLER_MARKED_PAID`, `BUYER_DISPUTED`, `CLOSED`, `ADMIN_OVERRIDE`) |
| `refund_case_events` | `1724800000000-RefundCases` | Lịch sử sự kiện ca hoàn (append-only) |
| `regions` | `1724810000000-CountryRegions` | Danh mục vùng quốc gia (`TW`, `VN`, `MY`, `SG`) |
| `sub_account_invites` | `1724820000000-SubAccounts` | Lời mời đăng ký tài khoản con dùng 1 lần (lưu `token_hash`) |
| `dividend_settlements` | `1724830000000-DividendSettlements` | Ảnh chụp quyết toán cổ tức theo quý (`RUNNING`/`COMPLETED`/`FAILED`) |
| `dividend_settlement_items` | `1724830000000-DividendSettlements` | Chi tiết chia cổ tức từng tài khoản (`attempts`, `last_error`, `last_attempt_at`) |

### 21.2 Cột mới bổ sung vào bảng hiện có (`ALTER TABLE ... ADD COLUMN`)
| Bảng | Các cột mới | Migration nguồn |
|---|---|---|
| `orders` | `payment_first_proof_at`, `payment_reject_count`, `payment_dispute_reason`, `payment_proof_history` | `1724100000000` |
| `orders` | `payment_proof_purged_at`, `evidence_purged_count`, `refund_proof_purged_at` | `1724300000000` |
| `orders` | `stale_bill_reminded_on`, `payment_reuploaded_at` | `1724720000000`, `1724770000000` |
| `orders` | `sales_eligible_before_refund_at`, `commission_refund_applied_cents`, `commission_refund_attempt_at` | `1724790000000` |
| `orders` | `region_code` (`VARCHAR(8) NOT NULL` sau backfill, không default) | `1724810000000` |
| `finance_configs` | `point_usd_value` (`NUMERIC(18,8) DEFAULT 0.99999`) | `1724200000000` |
| `notifications` | `created_by`, `expires_at`, `recipient_count`, `user_id`, `read_at` | `1724400000000` |
| `rma_requests` | `refund_amount` (`numeric(14,2)`), `refund_currency` (`varchar(8)`) | `1724620000000` |
| `backups` | `scheduled` (`boolean DEFAULT false`), `pruned_at` (`TIMESTAMPTZ`) | `1724730000000` |
| `users` | `region_code` (`varchar(8) DEFAULT 'TW'`) | `1724810000000` |
| `users` | `parent_account_id` (`uuid`), `root_account_id` (`uuid`), `sub_account_count` (`integer DEFAULT 0`) | `1724820000000` |
| `quarterly_rank_snapshots` | `region_code` (`varchar(8) DEFAULT 'TW'`) | `1724810000000` |

### 21.3 Trigger, Function & Ràng buộc (`CHECK` / `FK`) mới
- **Ràng buộc bảng:**
  - `chk_wallets_balances_non_negative` trên `wallets` (`1724500000000`).
  - `chk_regions_code` + `pk_regions` trên `regions` và FK `region_code -> regions(code)` trên `users`, `orders`, `quarterly_rank_snapshots` (`1724810000000`).
  - `CHECK` trạng thái/số tiền/parent<>self trên `refund_cases` (`1724800000000`), `users` (`1724820000000`), `dividend_settlements` & `dividend_settlement_items` (`1724830000000`).
- **Triggers bảo vệ bất biến & append-only (cùng `append_only_truncate_guard`):**
  - `trg_system_settings_history_append_only` (`1724700000000`).
  - `trg_dividend_rates_guard` (`1724740000000`), `trg_dividend_slot_entries_append_only` (`1724750000000`).
  - `trg_*_no_truncate` trên các bảng append-only (`1724760000000`, `1724780000000`, `1724790000000`, `1724800000000`, `1724830000000`).
  - `trg_order_paid_at_history_append_only` (`1724780000000`), `trg_commission_base_orders_append_only` (`1724790000000`).
  - `trg_refund_case_events_append_only`, `trg_refund_cases_guard`, `trg_refund_case_events_insert_guard`, `refund_case_events_case_check`, `refund_cases_event_check` (`1724800000000`).
  - `trg_orders_region_immutable` (`1724810000000`).
  - `trg_users_fill_root_account`, `trg_users_account_tree_immutable` (`1724820000000`).
  - `trg_dividend_settlements_guard`, `trg_dividend_settlement_items_guard`, `trg_dividend_settlements_no_truncate`, `trg_dividend_settlement_items_no_truncate` (`1724830000000`).

### 21.4 Chỉ mục mới (`INDEX` / `UNIQUE INDEX`)
- `orders`: `idx_orders_pending_proof_review` (`1724100000000`), `idx_orders_region_code` (`1724810000000`).
- `order_proof_files`: `idx_order_proof_files_order_id`, `_rma_id`, `_purge`, `_notice30`, `_notice45` (`1724300000000`).
- `notifications` / `notification_targets` / `notification_users`: `uq_notification_users_notif_user`, `idx_notification_targets_notification_id`, `_type_value`, `_shop_id`, `idx_notification_users_user_id`, `idx_notifications_created_at` (`1724400000000`).
- `order_refund_obligations`: `uq_order_refund_obligations_order_id`, `idx_order_refund_obligations_status` (`1724600000000`).
- `stock_ledger`: `uq_stock_ledger_slip_item_type` (`1724610000000`).
- `wash_trading_flags`: `uq_wash_trading_flags_order_rule`, `idx_wash_trading_flags_created` (`1724630000000`).
- `system_settings_history`: `idx_system_settings_history_key_at` (`1724700000000`).
- `dividend_rates` / `dividend_slot_entries`: `uq_dividend_rates_seq`, `idx_dividend_rates_effective`, `uq_dividend_slot_entries_seq`, `idx_dividend_slot_entries_user_quarter`, `idx_dividend_slot_entries_transfer` (`1724740000000`, `1724750000000`).
- `order_paid_at_history`: `idx_order_paid_at_history_order` (`1724780000000`).
- `commission_base_orders` & `commission_ledger`: `idx_commission_base_orders_order`, `idx_commission_ledger_base_run` (`1724790000000`), `idx_commission_ledger_movement_at` (`1724800000000`).
- `refund_cases` / `refund_case_events`: `uq_refund_cases_source`, `idx_refund_cases_status_created`, `_shop`, `_buyer`, `_order`, `uq_refund_case_events_seq` (`1724800000000`).
- `users` & `sub_account_invites`: `idx_users_parent_account_id`, `idx_users_root_account_id`, `idx_users_pending_activation_created`, `uq_sub_account_invites_token_hash`, `idx_sub_account_invites_parent_status` (`1724820000000`).
- `dividend_settlements` / `dividend_settlement_items` / `wallet_transactions`: `uq_dividend_settlements_quarter`, `uq_dividend_settlement_items_quarter_user`, `idx_dividend_settlement_items_quarter_status`, `_user`, `uq_dividend_settlement_items_wallet_tx`, `uq_wallet_transactions_dividend_ref` (`1724830000000`).

