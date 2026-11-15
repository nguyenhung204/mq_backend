# Security — MQ Backend

## 1. Authentication

### 1.1 JWT Cookie-based Authentication

```mermaid
sequenceDiagram
    participant Client as Browser
    participant API as Backend
    participant Redis as Redis

    Client->>API: POST /auth/login {email, password}
    API->>API: Verify password (Argon2)
    API->>API: Generate access_token (15min) + refresh_token (7d)
    API->>Redis: Store refresh_token hash
    API-->>Client: Set-Cookie: access_token (httpOnly, SameSite=Lax)
    API-->>Client: Set-Cookie: refresh_token (httpOnly, SameSite=Lax, path=/auth/refresh)
    
    Client->>API: GET /api/v1/users/me (cookie auto-sent)
    API->>API: Verify access_token from cookie
    API-->>Client: 200 {user data}

    Note over Client,API: access_token expired (15min)

    Client->>API: POST /auth/refresh (refresh_token cookie)
    API->>Redis: Validate + rotate refresh_token
    API-->>Client: New access_token + refresh_token cookies
```

### 1.2 Token Configuration

| Parameter | Default | Env Var |
|-----------|---------|---------|
| Access Token TTL | 900s (15 min) | `JWT_ACCESS_TTL_SECONDS` |
| Refresh Token TTL | 604800s (7 days) | `JWT_REFRESH_TTL_SECONDS` |
| Access Secret | — | `JWT_ACCESS_SECRET` |
| Refresh Secret | — | `JWT_REFRESH_SECRET` |

### 1.3 Password Security

- **Algorithm**: Argon2id (via `argon2` package)
- **Minimum length**: 8 characters
- **Requirements**: uppercase + lowercase + number
- **Storage**: Only hash stored, never plaintext

### 1.4 OTP Security

- **TTL**: 10 minutes (configurable via `OTP_TTL_MINUTES`)
- **Storage**: Redis with TTL auto-expire
- **Rate limit**: 5 requests/60s (register), 3 requests/60s (resend)
- **Length**: 6 digits
- **Dev mode**: `OTP_LOG_PLAINTEXT=1` logs OTP to console (NEVER in production)
- **Attempt counters (N4/M13/M-6)**: verification is limited per subject in Redis (`attempts:count:<scope>:<id>`, `attempts:lock:<scope>:<id>`): 5 failures within 15 min lock that subject for 15 min (HTTP 429, even with the correct secret); success resets the counter. The slot is reserved (atomic) before the hash check, so parallel guesses cannot exceed the limit, and the counter is created with its TTL in one `MULTI` (`SET key 0 EX 900 NX` + `INCR` + `TTL`), so a crash cannot leave a TTL-less counter (a legacy TTL-less one is repaired on the next hit). Scopes by authenticated user id: `wallet-pin` (transfer, withdraw, shop bank-info and QR changes), `wallet-pin-otp`, `email-change-otp`, `change-password` (current password). Every failure is audited in DB (`wallet.pin.verify_failed`, `wallet.pin_otp.verify_failed`, `user.email_change_otp.verify_failed`, `user.change_password.verify_failed`, ...; `reason=locked` on the locking attempt).
- **Unauthenticated OTPs (registration, password reset) - design (SEC-P2-02)**: a lock keyed by email alone would let anyone who knows an email lock the owner out of recovery. So the 5-failure/15-min lock is per (email, client IP bucket) (scopes `registration-otp`, `password-reset-otp`); the bucket is the IPv4 address or the IPv6 /64 prefix (an IPv6 client cannot rotate through addresses of its own /64), and the IP is `req.ip` (see TRUST_PROXY). Brute force from many IPs is bounded per code instead: a per-code `otp-burn` slot is reserved (atomic INCR) BEFORE the hash check, so at most 10 guesses are ever verified per code even for a parallel burst; the 10th wrong guess (or any later attempt) deletes the pending code, which must then be requested again (a new code gets a fresh budget; success clears it). The guess budget per code is therefore 10 / 1,000,000. Requesting codes is capped: 5 per hour per (email, IP bucket) and kind, and 20 per hour per email overall (registration start+resend share one budget, forgot-password has its own); above a cap the API answers exactly as before (generic message) but sends nothing, so it does not leak existence or throttling, and the first denial per window is audited (`user.otp_request.throttled`, `throttled=true`). A registration re-submit swallowed by the cap still stores the newly submitted password/name/referrer against the code that was already emailed (code and expiry unchanged), so verifying never completes with a stale hash.
  - **Real residual (not "never a lockout")**: an attacker with a few IPs (or any IPv6 /64s) can submit 10 wrong guesses and burn a pending code, repeatedly, so the owner may be unable to complete a reset or registration while the attack lasts; with enough IPs an attacker can also exhaust the owner's per-email hourly ceiling (20). One IP can neither lock the owner out (lock is per IP bucket) nor use up the owner's request budget (per-IP bucket cap), but several IPs together can spend the per-email ceiling of 20 requests/hour or burn codes, which is the residual. Mitigations in place: per-(email, IP bucket) lock, per-(email, IP bucket) and per-email hourly request caps, per-IP-bucket throttle on the `/auth/*` routes (IPv6 /64), audit of every failure and of the first throttle per window; further hardening (CAPTCHA, signed-link reset tokens, per-device cookies) is Phase 3 material.
  - **Deployment dependency**: with `TRUST_PROXY` unset behind a reverse proxy every client has the proxy's IP and the per-(email, IP) lock degrades to a per-email lock. The API logs a startup WARNING in production when `TRUST_PROXY` is unset/false; set it to the number of proxy hops.
- **Audit client IP (SEC-P2-01)**: audit rows and the request context use `req.ip` (Express applies `trust proxy` from `TRUST_PROXY`), never the raw `X-Forwarded-For`, and the value is truncated to 64 characters (`audit_logs.actor_ip` is varchar(64)), so a spoofed or oversized header can neither forge the IP nor make the audit insert fail.

---

## 2. Authorization — RBAC

### 2.1 Role Hierarchy

```mermaid
graph TD
    SA[SUPER_ADMIN] --> ADMIN
    ADMIN --> SELLER
    ADMIN --> WAREHOUSE
    ADMIN --> CS
    ADMIN --> ACCOUNTANT
    SELLER --> BUYER
    BUYER --> GUEST
```

### 2.2 Roles

| Role | Mô tả | Scope |
|------|--------|-------|
| GUEST | Chưa đăng nhập | Public endpoints only |
| BUYER | Đã đăng ký | Mua hàng, đánh giá |
| SELLER | Chủ shop | Quản lý shop + products |
| WAREHOUSE | Nhân viên kho | Quản lý tồn kho (1 shop) |
| CS | Nhân viên CSKH | Xử lý khiếu nại (1 shop) |
| ACCOUNTANT | Kế toán | Xem tài chính (1 shop) |
| ADMIN | Quản trị viên | Quản lý toàn hệ thống |
| SUPER_ADMIN | Super Admin | Full access + role assignment |

### 2.3 Permission Matrix (Trích lọc)

| Permission | BUYER | SELLER | WAREHOUSE | CS | ADMIN | SUPER_ADMIN |
|-----------|-------|--------|-----------|-------|-------|-------------|
| VIEW_PROFILE | SELF | SELF | SELF | SELF | ALL | ALL |
| CREATE_ORDER | ✓ | ✓ | — | — | — | ✓ |
| CREATE_PRODUCT | — | SHOP | — | — | ALL | ALL |
| VIEW_INVENTORY | — | SHOP | SHOP | — | ALL | ALL |
| UPDATE_ORDER | — | SHOP | — | — | ALL | ALL |
| APPROVE_SELLER | — | — | — | — | ✓ | ✓ |
| CONFIG_MLM | — | — | — | — | ✓ | ✓ |
| ASSIGN_ROLES | — | — | — | — | — | ✓ |

### 2.4 Permission Enforcement

```typescript
// Controller level
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(Permission.CREATE_ORDER)
```

- `JwtAuthGuard`: Extracts user from cookie JWT
- `PermissionsGuard`: Checks user.roles against required permissions via `RbacService`
- Scope-aware: SHOP scope checks `user.shopId === resource.shopId`

### 2.4a Quy tắc guard (Phase 1 authz, 2026-11)

`PermissionsGuard` áp dụng các quy tắc sau (xem `common/guards/permissions.guard.ts`):

| Quy tắc | Chi tiết |
|---------|----------|
| APPROVE chỉ để duyệt | Role có scope `APPROVE` (cell `P` trong ma trận) chỉ được **ghi** (POST/PUT/PATCH/DELETE) trên handler có `@ApprovalAction()`. Ghi trực tiếp vẫn cần ALL/SELF/SHOP. Đọc (GET) luôn được. |
| `/admin/*` mặc định là staff | Controller `admin/*` luôn từ chối scope SELF (BUYER) và từ chối scope SHOP (SELLER) trừ khi handler/class có `@ScopedAdminRoute()` (seller desk; service tự giới hạn theo shop). Route mới dưới `/admin` mặc định chỉ staff. |
| Nhiều permission | `@RequirePermissions(A, B)` yêu cầu **tất cả** đều đạt. Dùng để loại một role dùng chung cell `P` (vd. mark-collected = `PAYOUT_SELLER` + `CONFIG_FEE` => ADMIN bị loại). |
| Runtime override | `rbac_permission_overrides` vẫn áp dụng sau ma trận mặc định; bảng dưới là **mặc định**. Super Admin có thể thay đổi bằng override, nhưng override APPROVE vẫn không mở được ghi trực tiếp. |

Danh sách route có `@ApprovalAction()` được khóa bởi test `common/rbac/route-authz.spec.ts`; thêm route duyệt mới phải sửa danh sách đó có chủ đích.

**Bảng quyền duyệt (mặc định):**

| Hành động | Permission | ACCOUNTANT | ADMIN | SUPER_ADMIN |
|-----------|-----------|:---:|:---:|:---:|
| Tạo finance config | CONFIG_FEE | - | - | tạo (maker) |
| Duyệt/từ chối finance config | CONFIG_FEE | duyệt (không phải của mình) | - | duyệt (kể cả của mình, có audit) |
| Tạo phiếu đối soát seller | PAYOUT_SELLER | - | - | tạo (maker) |
| Duyệt/từ chối phiếu đối soát | PAYOUT_SELLER | duyệt (không phải của mình) | duyệt (không phải của mình) | duyệt |
| Duyệt/từ chối yêu cầu rút điểm | APPROVE_PAYOUT | duyệt (không phải của mình) | duyệt (không phải của mình) | duyệt |
| Xử lý chi (process) rút điểm | PROCESS_PAYOUT | - | - | có |
| Đánh dấu đã thu phí sàn | PAYOUT_SELLER + CONFIG_FEE | có | - | có |
| Đánh dấu kỳ hoa hồng đã trả | APPROVE_MLM (ACCOUNTANT=P, ADMIN=N) | có | - | có |
| Chạy tháng/quý, flush hoa hồng | APPROVE_MLM | - | - | có (không có route duyệt) |
| Điều chỉnh điểm ví | ADJUST_POINTS | - | - | có |
| Duyệt shop / sản phẩm / khuyến mãi / DSAR | APPROVE_SELLER / APPROVE_PRODUCT / APPROVE_PROMO / PROCESS_DSAR | - | duyệt | duyệt |
| FX, backup, RBAC override, CONFIG_MLM, khóa shop, ẩn sản phẩm, gán role | CONFIG_SYS / BACKUP_RESTORE / CONFIG_MLM / SUSPEND_SHOP / APPROVE_PRODUCT (hide) / ASSIGN_ROLES | - | - | có (ô `P` không có route duyệt tự nhiên: chỉ SUPER_ADMIN) |

**Maker-checker** (`common/rbac/maker-checker.ts`): người tạo finance config / phiếu đối soát / yêu cầu rút điểm không được duyệt hay từ chối chính nó, trừ SUPER_ADMIN (toàn quyền). Khi SUPER_ADMIN tự duyệt, audit log có `meta.selfApproved = true`.

**Phạm vi dữ liệu (Phase 1):** `/admin/mlm/*` và `/admin/commission/*` chỉ ALL/APPROVE (staff); người dùng xem cây/hoa hồng của mình qua `/mlm/*`. Seller đọc phiếu đối soát và mark phí sàn chỉ của shop mình. `/cs/customers` với SELLER chỉ trả khách đã đặt hàng tại shop của seller. Chuyển kho (`/inventory/transfers`) phải thuộc kho của shop người gọi (ALL scope không giới hạn). WAREHOUSE/CS không chuyển đơn sang CONFIRMED/DELIVERED (cần `CONFIRM_ORDER_PAYMENT`); force-complete / force-close-* / mark-refunded của RMA cần thêm `FORCE_ORDER_PAYMENT` (ADMIN/SUPER_ADMIN).

**Dữ liệu ngân hàng & storage (N6, P4):** `GET /shops/:id/payment-profile` đọc được bởi mọi user đã đăng nhập cho shop APPROVED và không bị suspend (checkout hiển thị trước khi có đơn; shop khác trả 404). Bảo vệ N6 là **PIN ví 6 số** khi đổi nơi nhận tiền: cả `PATCH /shops/me/bank-info` (field `pin`) và `POST /shops/me/qr` (field multipart `pin`); chưa đặt PIN thì phải đặt trước; audit ghi `pinVerified` và tên trường đổi. `qrUrl` phải là QR do chính shop upload (`shops/{shopId}/qr/`). `ResponseInterceptor` chỉ ký URL private theo nhóm route (orders/rma, shops, finance/reports, admin/backups) và với khóa gắn user id (shop-documents, reports/finance) chỉ ký cho chính chủ ngoài `/admin` (không ký khi không có user id). Xóa file thương hiệu chỉ trong `shops/{shopId}/{kind}/`.

**A3 (RMA):** force-complete, force-close-goods-returned, force-close-abandoned, force-receive, force-accept-return, force-refund-sent và mark-refunded cần thêm `FORCE_ORDER_PAYMENT` (ADMIN/SUPER_ADMIN). `resolve-dispute` vẫn thuộc CS.

**Triển khai - kiểm tra `rbac_permission_overrides` trước khi deploy:** override runtime được áp dụng sau ma trận mặc định. Một dòng override cũ (vd. `ADMIN:APPROVE_MLM`, hoặc nâng ô `P` lên `ALL`) có thể khôi phục quyền cũ và vượt qua các thay đổi mặc định của Phase 1; route ghi trực tiếp như wallet adjust không có maker-checker. Liệt kê và rà soát các dòng này trên môi trường đích trước khi deploy.

**Rủi ro còn lại đã biết (chấp nhận / chuyển phase):**
- Tài khoản nhiều role (SELLER + WAREHOUSE/CS): bước CONFIRMED/DELIVERED đã kiểm tra theo `CONFIRM_ORDER_PAYMENT` (phạm vi shop), nhưng `SYNC_INVENTORY=ALL` của WAREHOUSE vẫn gỡ giới hạn shop của chuyển kho và `UPDATE_ORDER=ALL` vẫn áp dụng cho PACKED/SHIPPED. Cần Admin/Super Admin gán role hỗn hợp; nên tránh gán SELLER cùng WAREHOUSE/CS (chấp nhận).
- WAREHOUSE/CS giữ phạm vi ALL trên `UPDATE_ORDER`, `SYNC_INVENTORY`, `PROCESS_RMA` (chưa bị giới hạn theo shop; xem S-06). Ngoài phạm vi Phase 1.
- `GET /admin/shops[/:id]` cho WAREHOUSE (VIEW_INVENTORY=ALL) và trả `taxId`/`bankInfo`: chuyển Phase 3.
- PIN ví, OTP (đăng ký, đặt lại mật khẩu, đổi email, PIN ví) và đổi mật khẩu đã có bộ đếm số lần thử từ Phase 2 (xem 1.4).
- Trong nhóm route orders/rma, một trường văn bản tự do do buyer nhập mà đúng bằng một URL `orders/...` vẫn có thể được ký (cần biết khóa UUID).

### 2.5 RBAC Permission Override

- `RbacPermissionOverride` entity cho phép admin override permission per-role
- Dùng cho trường hợp cần tạm thời grant/revoke permission
- Mọi override đều ghi audit log

---

## 3. Rate Limiting

| Scope | Limit | Window |
|-------|-------|--------|
| Global (default) | 100 requests | 60 seconds |
| `/auth/register` | 5 requests | 60 seconds |
| `/auth/register/resend-otp` | 3 requests | 60 seconds |
| `/auth/forgot-password/request-otp` | 5 requests | 60 seconds |

**Implementation**: `@nestjs/throttler` (ThrottlerGuard global)

---

## 4. Idempotency

- Áp dụng cho: checkout, financial transactions (gồm `POST /admin/wallet/adjust` và `POST /admin/wallet/payouts/:id/process`; header bắt buộc, UI admin tự sinh key)
- Header: `Idempotency-Key: <uuid-v4>`
- Storage: Redis (TTL 24h)
- Logic:
  1. Hash(key + body) → check Redis
  2. Nếu có → trả cached response
  3. Nếu không → execute, cache result
  4. Cùng key + khác body → 409 Conflict

---

## 5. Input Validation

### Global Pipe

```typescript
app.useGlobalPipes(new ValidationPipe({
  whitelist: true,           // Strip unknown fields
  forbidNonWhitelisted: true, // Reject unknown fields
  transform: true,           // Auto-transform types
}));
```

### Validation Stack

| Layer | Tool | Vai trò |
|-------|------|---------|
| DTO | class-validator | Declarative validation |
| Transform | class-transformer | Type coercion |
| Pipe | ParseUUIDPipe | UUID param validation |
| Service | Custom checks | Business rule validation |

---

## 6. CORS

```typescript
app.enableCors({
  origin: config.get<string[]>('corsOrigins'), // Whitelist
  credentials: true, // Allow cookies
});
```

- Default dev: `http://localhost:3001`
- Production: Set `CORS_ORIGINS` env var (comma-separated)

---

## 7. Cookie Security

| Attribute | Value | Mục đích |
|-----------|-------|----------|
| httpOnly | true | Chống XSS |
| secure | true (prod) | HTTPS only |
| sameSite | Lax | Chống CSRF |
| path (refresh) | /api/v1/auth/refresh | Giới hạn scope |

---

## 8. Audit Logging

### Những gì được ghi log

- Tất cả thay đổi role/permission
- Login/logout events
- Financial operations (commission, payout, adjust)
- Money-integrity events: `commission.reversal.failed`, `commission.late_order`, `admin.wallet.payout.unreconciled` (these three are exempt from the 90-day `AuditCleanupJob` purge), PIN/OTP failures (see 1.4)
- Order status changes
- Admin actions (approve/reject/suspend)
- DSAR requests

### AuditLog Entity

| Field | Mô tả |
|-------|--------|
| action | Hành động (CREATE/UPDATE/DELETE) |
| entity | Entity bị ảnh hưởng |
| entity_id | ID entity |
| actor_id | User thực hiện |
| changes | JSONB diff (old vs new) |
| ip_address | IP request |
| created_at | Timestamp |

---

## 9. Data Protection

### DSAR (Data Subject Access Request)

- User có thể yêu cầu xem/xóa dữ liệu cá nhân
- Admin xử lý DSAR requests
- Soft-delete: data anonymized, không xóa vĩnh viễn
- Đáp ứng GDPR-like requirements

### Sensitive Data Handling

| Data | Xử lý |
|------|--------|
| Password | Argon2id hash, never stored plain |
| Wallet PIN | Argon2id hash |
| Finance secrets | AES-256-GCM encryption |
| OTP | Redis store with TTL, auto-expire |
| Refresh token | Hash stored, rotated on use |

---

## 10. Security Headers & Middleware

| Concern | Giải pháp |
|---------|-----------|
| XSS | httpOnly cookies, CSP (frontend) |
| CSRF | SameSite=Lax cookies |
| Injection | Parameterized queries (TypeORM) |
| Rate limit | ThrottlerGuard |
| DoS | Throttle + request size limit |
| File upload | Multer with size/type validation |
| Path traversal | MinIO bucket isolation |

---

## 10b. Order and inventory integrity (Phase 2)

- Cancel after payment is staff-only (CANCEL_ORDER with ALL/APPROVE) and writes a refund obligation + audit.
- Violation-locked shops (`violationFlag`, `isSuspended`, status REJECTED) are 404 on storefront and payment-profile.
- Express `trust proxy` comes from `TRUST_PROXY` (hops or false).

## 10c. Phase 3 hardening

- **Audit persistence (S1)**: the money actions `admin.commission.period.mark_paid`, `fx.rates.update`, `settlement.void_on_refund` and `settlement.refund_after_payout` are now written to `audit_logs` (they were log-only). Money actions (prefixes in `MONEY_ACTION_PREFIXES`: `admin.wallet.`, `admin.commission.`, `admin.finance.`, `admin.order.`, `wallet.`, `commission.`, `finance.`, `fx.`, `settlement.`, `order.refund_obligation.`, `admin.mlm.commissions.`, `admin.mlm.referral_rate.`, `admin.mlm.rank*`, `mlm.rank.`, `rma.`, `order.payment.`, `order.sales_eligible*`, `shop.bank_info.`, `shop.payment_qr.`) are kept `AUDIT_MONEY_RETENTION_DAYS` (a plain integer 90-36500, default 365; anything else falls back to 365 with a startup warning, so a typo cannot break the nightly purge); other rows keep 90 days. A failed insert is logged at error level with the action name and counted (`AuditLogger.getPersistFailureCount()`); the request is not failed.
- **Maintenance flag (S2)**: the backup worker sets `maintenance:writes` with a 120 s TTL, refreshes it every 30 s while the dump runs and deletes it in `finally`. A crashed worker leaves the platform read-only for at most 120 s.
- **bank_info at rest (S4)**: `shops.bank_info`, `payout_requests.bank_info` and `rma_requests.bank_info` are encrypted (AES-256-GCM, `FINANCE_ENCRYPTION_KEY`) by a TypeORM column transformer (`common/crypto/bank-info-cipher.ts`). Stored value: `{"__enc":"v1","data":"iv.tag.cipher"}`. Reads accept both that envelope and legacy plaintext objects; writes always encrypt; there is no backfill (a legacy row is re-encrypted the next time its bank info is saved). In production an unconfigured cipher throws instead of writing plaintext. Changing `FINANCE_ENCRYPTION_KEY` makes existing ciphertext unreadable: rotate only with a re-encrypt step. Account numbers are masked (`****1234`) in notification bodies and redacted in logs (`LOG_REDACT_OPTIONS`: top level, one and two wildcard levels, audit meta/before/after; deeper nesting is not covered, so never log whole payout/shop/RMA objects). New envelopes also carry `kid` (first 8 hex of sha256 of the key); reads accept envelopes without it. At startup `FinanceCryptoService` encrypts and decrypts a sentinel and aborts boot with `FINANCE_ENCRYPTION_KEY self-test failed` if that does not work. A decrypt failure raises `BankInfoDecryptError` naming the column (`shops.bank_info`, `payout_requests.bank_info`, `rma_requests.bank_info`) and, when known, both key ids; it never contains the value or the key. Saving any RMA rewrites its (re-encrypted) `bank_info`, so legacy RMA rows are encrypted on their next save of any kind.
- **Key rotation procedure (S4)**: there is no online rotation. Outline: (1) maintenance window, take a DB backup; (2) deploy a one-off script that loads with the OLD key configured (`FINANCE_ENCRYPTION_KEY=<old>`), reads every row of the three tables through the entities (plaintext objects), writes them to memory/temp JSON on an encrypted volume; (3) restart with the NEW key and save each row back through the entity (new envelopes get the new `kid`); (4) count rows whose `bank_info->>'kid'` differs from the new key id (must be 0 for jsonb tables; RMA is text JSON); (5) verify reads, keep the backup until verified. Also re-encrypt `finance_configs` secrets, which share the key. Step (2) leaves plaintext bank data in the temp JSON: keep it on an encrypted volume, never in a synced/backed-up folder, and destroy it right after step (5) with a secure delete (`shred -u file.json` on a local disk; on SSD/copy-on-write or network storage shredding is unreliable, so delete the whole encrypted volume or use `tmpfs`/RAM disk instead). Limitation: the cipher holds one key and cannot read old and new ciphertext at once, so the app must be stopped (writes and reads of these tables) between loading with the old key and the first start with the new key: plan downtime; there is no online or dual-key rotation. Never change the key without this: old ciphertext becomes unreadable and list endpoints touching those rows return 500.
- **Formula injection (N7)**: CSV/XLSX finance exports prefix text cells starting with `= + - @` (after optional whitespace) or TAB/CR with `'`; plain numbers are untouched. The apostrophe is shown literally in spreadsheet cells and applies to any text starting with `+` (for example a phone number `+84...`): accepted, safe-side behaviour.
- **KYC PDF (N8)**: the upload must start with `%PDF-`; stored with `Content-Disposition: attachment`.
- **Transfer preview (N9)**: `POST /wallet/transfer/preview` returns `maskedEmail`, `maskedName`, `inNetwork` and `userId` only for downline recipients.
- **Checkout limits (N10)**: at most 50 lines (`ArrayMaxSize`) and quantity 1..9999 on checkout, admin checkout and shipping quote.
- **CSRF (N11)**: with `CSRF_ORIGIN_CHECK` on (default in production), POST/PUT/PATCH/DELETE that carry an auth cookie must have an `Origin` in `CORS_ORIGINS` (exact match; an empty Origin counts as missing and only then the `Referer` is used); otherwise 403 `CSRF_ORIGIN_REJECTED`. There is no same-host shortcut: to use Swagger UI with cookies in production add the API origin to `CORS_ORIGINS` or use a bearer token. The rejection log prints the path without its query string. Registered through `applyCsrfOriginCheck` (tested). Requests without auth cookies (bearer clients, login) are not checked.
- **Categories (P5)**: re-parenting rejects a parent that is the category or one of its descendants (422 `CATEGORY_PARENT_CYCLE`) under a tree-wide advisory lock. The check walks UP from the proposed parent and rejects when it meets the moved category, so it holds at any depth; the recursive walks are capped at 1000 hops only to terminate on corrupt data.
- **Reviews (P6)**: a buyer cannot delete a review an admin hid (403 `REVIEW_NOT_ALLOWED`), so delete + re-post cannot reset moderation. Data-subject erasure (DSAR execute) is not affected: it soft-deletes every review of the user, hidden ones included (tested).
- **Wash-trading flags (N3, flags only)**: on `ORDER_SALES_ELIGIBLE` the service records `wash_trading_flags` rows (rules `REFERRAL_CHAIN_LINK`, `SHARED_BANK_ACCOUNT`; account comparison by SHA-256 fingerprint in memory, nothing persisted) and an audit `commission.wash_trading.flag`. Nothing is blocked and no payout changes. Read with `GET /admin/wash-trading-flags` (VIEW_AUDIT_LOG). Like the refund-obligation reads (APPROVE_PAYOUT), the service also requires ALL or APPROVE scope, so a runtime RBAC override giving SELLER a SHOP scope on those permissions does not open them.
- **/admin/shops**: taxId, bank info and the KYC document URL are masked for readers without APPROVE_SELLER or PAYOUT_SELLER ALL/APPROVE (e.g. WAREHOUSE).
- **Payout resolve**: `POST /admin/wallet/payouts/:id/resolve` is a direct SUPER_ADMIN action (PROCESS_PAYOUT, no `@ApprovalAction`), see deployment.md.

## 11. Maintenance Mode

- `MaintenanceWritesInterceptor`: Block mọi POST/PUT/PATCH/DELETE khi maintenance
- Chỉ GET requests được phép
- Kích hoạt qua Redis flag hoặc env var
- Trả 503 Service Unavailable

---

## 12. Encryption

### Finance Encryption

- **Algorithm**: AES-256-GCM
- **Key**: 32-byte hex string via `FINANCE_ENCRYPTION_KEY`
- **Usage**: Mã hóa bank details, payment credentials
- **Warning**: Dev fallback key is insecure — MUST set in production

---

## 13. Checklist Security Production

| # | Item | Status |
|---|------|--------|
| 1 | Set `JWT_ACCESS_SECRET` (random 256-bit) | Required |
| 2 | Set `JWT_REFRESH_SECRET` (random 256-bit) | Required |
| 3 | Set `FINANCE_ENCRYPTION_KEY` (random 32-byte hex) | Required |
| 4 | Set `COOKIE_SECURE=true` | Required |
| 5 | Set `CORS_ORIGINS` to production domain | Required |
| 6 | Set `OTP_LOG_PLAINTEXT=0` | Required |
| 7 | Set `TYPEORM_SYNC=false` | Required |
| 8 | Set `LOG_LEVEL=warn` or `error` | Recommended |
| 9 | Enable HTTPS (reverse proxy) | Required |
| 10 | Set strong `POSTGRES_PASSWORD` | Required |
| 11 | Set strong `MINIO_ROOT_PASSWORD` | Required |
| 12 | Restrict Postgres to internal network | Required |
| 13 | Set `TRUST_PROXY=<hops>` (e.g. `1`) when the API sits behind a reverse proxy; default `false`. Never `true` (client-spoofable). Without it the login throttler shares one bucket for all clients and audit IPs are the proxy's | Required behind proxy |

## 10d. CR 11/11 phase A

- **Settings store**: `GET /admin/settings`, `GET /admin/settings/:key/history` need `CONFIG_SYS` (ADMIN has the APPROVE scope, which is enough for reads; SUPER_ADMIN). `PUT /admin/settings/:key` needs `CONFIG_SYS` and is not an `@ApprovalAction`, so an APPROVE-scope role is refused on the mutating route: **only SUPER_ADMIN can write** (same pattern as `PUT /admin/fx/rates`). BUYER and SELLER get 403 (route-authz test). Each change needs a reason, is persisted to `audit_logs` (`admin.settings.update`, before/after) and appended to the DB-immutable `system_settings_history`.
- **Auto-cancel of stale bills** is a system action: audit `order.auto_cancel_stale_bill` is in the money families (365 days), actor null.
- **Scheduled backup** actor is the all-zero UUID (no real user); its audit rows carry no actor. Backup files of scheduled runs older than the 7 newest are deleted from object storage.
- **Proof retention**: payment bills are kept 1 year from completion (business-rules CR-R7); the money audit retention (365 days) is unchanged.

## 10e. CR 11/11 phase A2 (dividend, partial refund)

- `/admin/dividend/*` reads need `VIEW_MLM_COMSN` (ACCOUNTANT, ADMIN, SUPER_ADMIN); writes need `CONFIG_MLM` without `@ApprovalAction`: only SUPER_ADMIN (an ADMIN with the APPROVE scope is refused on the mutating routes). BUYER/SELLER/WAREHOUSE/CS get 403 (route-authz truth rows). Writes carry `@Idempotent()`, a mandatory reason, and are audited (`admin.dividend.rate.create`, `admin.dividend.slots.set`, `admin.dividend.slots.transfer`: persisted and kept 365 days as money actions).
- Rate and slot history are immutable at the database level (triggers); a rate cannot be dated in the past; a locked quarter rejects edits and never reopens even if the edit window setting is raised.
- The report runs in a read-only database transaction and the module has no import of wallet/ledger/commission/order code (static test), so it cannot move money.
- RMA `refundAmount` is validated in cents (<= remaining order total); a partial refund triggers no commission reversal.
