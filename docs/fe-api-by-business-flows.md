# FE API — map theo flow nghiệp vụ (001 → 010)

Tài liệu dành cho Frontend: map **flowchart nghiệp vụ → endpoint HTTP** thật trong NestJS.

| Mục | Giá trị |
|-----|---------|
| Base URL | `/api/v1` |
| Auth | `Authorization: Bearer <accessToken>` (trừ endpoint ghi **Public**) |
| OpenAPI (FE) | [`openapi.json`](./openapi.json) — `pnpm openapi:export`; Swagger UI `/docs` |
| Contract theo feature | `specs/{feature}/contracts/*-api.yaml` |
| Sync YAML ↔ code | [`openapi-contract-sync.md`](./openapi-contract-sync.md) |
| Local thật (Postgres) | [`local-real-stack.md`](./local-real-stack.md) — `PERSISTENCE_MODE=prisma` + seed admin |
| Flow diagram | `specs/{feature}/flow-*.png` |
| Smoke nghiệp vụ BE | `pnpm test:flows` / `tests/business-flows/` |

**Qui ước cột**

- **Auth**: `—` = public; `Bearer` = JWT; kèm role/permission nếu bắt buộc.
- **Lỗi thường gặp**: mã HTTP + ý nghĩa FE nên xử lý.

---

## Mục lục

1. [001 — User Account](#001--user-account)
2. [002 — Shop Onboarding](#002--shop-onboarding)
3. [003 — Product & Listing](#003--product--listing)
4. [004 — Warehouse & Inventory](#004--warehouse--inventory)
5. [005 — Order Flow](#005--order-flow)
6. [006 — Marketing & Promotions](#006--marketing--promotions)
7. [007 — Payment & Finance](#007--payment--finance)
8. [008 — Internal Admin & Compliance](#008--internal-admin--compliance)
9. [009 — MLM & Wallet](#009--mlm--wallet)
10. [010 — Commission](#010--commission)
11. [Cheat sheet theo role](#cheat-sheet-theo-role)
12. [Endpoint không phải HTTP](#endpoint-không-phải-http)
13. [Endpoint phụ / OpenAPI gaps đã đóng](#endpoint-phụ--openapi-gaps-đã-đóng)

---

## 001 — User Account

Contract: `specs/001-user-account/contracts/auth-api.yaml`

### 1.1 Đăng ký

| Bước flow | Method | Path | Auth | Body / notes | Success | Lỗi |
|-----------|--------|------|------|--------------|---------|-----|
| Gửi OTP (chưa tạo account) | `POST` | `/auth/register` | — | `{ email, password }` | `200` OTP sent | `400` format; `409` email đã dùng; `429` rate limit |
| Xác thực OTP → tạo BUYER | `POST` | `/auth/register/verify-otp` | — | `{ email, code }` | `201` + `user`; **Set-Cookie** `access_token` + `refresh_token` (HttpOnly) | `400` OTP sai/hết hạn |
| Gửi lại OTP | `POST` | `/auth/register/resend-otp` | — | `{ email }` | `200` | `429` |

FE (`http://localhost:3001`): gọi API với `credentials: 'include'`. CORS `CORS_ORIGINS`. Guard đọc cookie hoặc `Authorization: Bearer` (fallback).

FE: lưu access/refresh từ `201` rồi redirect Home (auto login).

### 1.2 Đăng nhập / session (hỗ trợ)

| Method | Path | Auth | Success |
|--------|------|------|---------|
| `POST` | `/auth/sign-in` | — | `200` tokens; `403` nếu LOCKED |
| `POST` | `/auth/refresh` | — | `200` tokens mới |
| `POST` | `/auth/sign-out` | Bearer | `204` |

### 1.2b Quên mật khẩu

| Bước | Method | Path | Auth | Body | Success | Lỗi |
|------|--------|------|------|------|---------|-----|
| Gửi OTP | `POST` | `/auth/forgot-password/request-otp` | — | `{ email }` | `200` generic (không lộ email tồn tại) | `400` format; `429` |
| OTP + MK mới | `POST` | `/auth/forgot-password/reset` | — | `{ email, code, newPassword }` | `200`; invalidate session | `400` OTP / MK yếu |

Chỉ gửi OTP khi account **ACTIVE**. Sau reset phải đăng nhập lại.

### 1.3 Hồ sơ của tôi

| Bước flow | Method | Path | Auth | Body | Success | Lỗi |
|-----------|--------|------|------|------|---------|-----|
| Lấy profile | `GET` | `/users/me` | Bearer | — | `200` | `401` |
| Cập nhật (không đổi email) | `PATCH` | `/users/me` | Bearer | `{ fullName?, avatarUrl? }` | `200` profile | `400` format |
| Upload ảnh đại diện | `POST` | `/users/me/avatar` | Bearer | **multipart** field `avatar` (jpeg/png/webp ≤**3MB**) | `200` profile; virus stub → resize max **512** → **WebP** → MinIO; xóa object avatar cũ | `400` `AVATAR_*` / `VIRUS_DETECTED` |
| Đổi email → gửi OTP email mới | `POST` | `/users/me/email/request-otp` | Bearer | `{ email }` | `200` | `409` email đã dùng |
| Xác thực OTP → lưu email | `POST` | `/users/me/email/verify-otp` | Bearer | `{ email, code }` | `200` profile | `400` OTP |
| Đổi mật khẩu | `PATCH` | `/users/me/password` | Bearer | `{ currentPassword, newPassword }` | `200` | `400` MK cũ sai |

Avatar: FE upload file gốc; BE virus-stub → resize (max cạnh 512) → luôn lưu `.webp` → set `avatarUrl` (CDN nếu có `STORAGE_CDN_URL`). Đổi avatar sẽ xóa object MinIO cũ (best-effort).

### 1.4 Admin: khóa / mở / xóa user

| Action | Method | Path | Auth | Success | Side effect |
|--------|--------|------|------|---------|-------------|
| List | `GET` | `/admin/users?status=&page=` | Admin+ | `200` | — |
| LOCK | `POST` | `/admin/users/{userId}/lock` | Admin+ | `200` | Force logout + mail queue |
| UNLOCK | `POST` | `/admin/users/{userId}/unlock` | Admin+ | `200` | Mail queue |
| DELETE | `DELETE` | `/admin/users/{userId}` | Admin+ | `204` | Soft-delete (`DELETED`) + free email + mail queue |

---

## 002 — Shop Onboarding

Contract: `specs/002-shop-onboarding/contracts/shop-api.yaml`

### 2.1 Buyer mở shop

| Bước flow | Method | Path | Auth | Body | Success | Lỗi |
|-----------|--------|------|------|------|---------|-----|
| Xem shop hiện tại | `GET` | `/shops/me` | Bearer BUYER+ | — | `200` (mọi status) | `404` chưa có shop |
| Gửi / resubmit hồ sơ | `POST` | `/shops/apply` | Bearer BUYER | **multipart**: `name`, `taxId`, `countryCode`, `document` (file) | `201` `PENDING`; **NotificationHub** outbox → mail `SHOP_APPLICATION_NEW` + in-app + SSE | `403` / `409` |

Realtime: `GET /notifications/stream` (SSE, mọi user đã đăng nhập). In-app bền (Prisma `InAppNotification`): `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`. Outbox `NotificationOutbox` retry mail; TTL archive ~90 ngày (`NOTIFICATION_TTL_DAYS`).


Upload giấy tờ **nằm trong** `apply` — không có endpoint upload riêng.

Resubmit chỉ khi shop đang `REJECTED`.

### 2.2 Admin duyệt / vi phạm

| Bước flow | Method | Path | Auth | Body | Success | Lỗi |
|-----------|--------|------|------|------|---------|-----|
| List | `GET` | `/admin/shops?status=PENDING` | Admin+ | — | `200` | `403` |
| Chi tiết | `GET` | `/admin/shops/{shopId}` | Admin+ | — | `200` | `404` |
| Duyệt | `POST` | `/admin/shops/{shopId}/approve` | Admin+ | — | `200` APPROVED + SELLER; hub → mail/in-app/SSE owner | `409` không PENDING |
| Từ chối | `POST` | `/admin/shops/{shopId}/reject` | Admin+ | `{ reason }` (1–150) | `200` REJECTED; hub → mail/in-app/SSE owner | `400` thiếu lý do |
| Khóa vi phạm | `POST` | `/admin/shops/{shopId}/violation-lock` | Admin+ | `{ reason? }` | `200` REJECTED; hub → mail/in-app/SSE owner | `409` không APPROVED |

Owner realtime: cùng `GET /notifications/stream` (SSE theo user đang đăng nhập).

---

## 003 — Product & Listing

Contract: `specs/003-product-listing/contracts/product-api.yaml`

### 3.1 Seller: tạo / sửa / ẩn

Shop phải `APPROVED` và không suspended → không thì `403`.

| Action | Method | Path | Auth | Notes | Success |
|--------|--------|------|------|-------|---------|
| List SP shop | `GET` | `/products?status=&page=` | Seller | — | `200` |
| Chi tiết | `GET` | `/products/{productId}` | Seller | — | `200` |
| Tạo mới | `POST` | `/products` | Seller | → `PENDING` | `201` |
| Sửa | `PATCH` | `/products/{productId}` | Seller | REJECTED + sửa field nhạy cảm → về `PENDING`; không thì giữ status | `200` |
| Ẩn | `POST` | `/products/{productId}/hide` | Seller | → `HIDDEN` | `200` |

### 3.2 Admin duyệt SP + danh mục

| Action | Method | Path | Body | Success |
|--------|--------|------|------|---------|
| Queue | `GET` | `/admin/products?status=` | — | `200` |
| Duyệt lên sàn | `POST` | `/admin/products/{productId}/approve` | — | `ACTIVE` + notify |
| Từ chối | `POST` | `/admin/products/{productId}/reject` | `{ reason }` bắt buộc | `REJECTED` |
| Ẩn (vi phạm/hết hàng) | `POST` | `/admin/products/{productId}/hide` | `{ reason? }` | `HIDDEN` |
| Tạo danh mục | `POST` | `/admin/categories` | `{ name, nameVi?, slug?, parentId? }` | `200` — `id` = `cat-{slug}` |
| Sửa danh mục | `PATCH` | `/admin/categories/{categoryId}` | `{ name?, nameVi?, parentId? }` | `200` |
| Chi tiết SP (admin) | `GET` | `/admin/products/{productId}` | — | Full fields cho màn duyệt |
| Hàng cấm | `GET/POST/DELETE` | `/admin/catalog/banned` | `{ keyword, reason }` | MANAGE_BANNED; approve SP khớp keyword → `403 PRODUCT_BANNED` |

Permission: `products:admin` / `catalog:banned:manage`.

### 3.3 Khách xem listing + danh mục + PDP

| Method | Path | Auth | Query / Notes | Logic FE |
|--------|------|------|---------------|----------|
| `GET` | `/categories` | **Public** | — | Catalog (seed + admin-created). Dùng `id` cho `categoryId`. |
| `GET` | `/products/listing` | **Public** | `q`, `categoryId`, `page`, `pageSize` | Chỉ `ACTIVE` + shop `APPROVED`. `stock==0` → watermark hết hàng; `stock>0` → card bình thường. SP hết hàng **vẫn hiện**. |
| `GET` | `/products/listing/{productId}` | **Public** | — | PDP: cùng rule listing + `description`, `images`, `attributes`. |

Status SP: `PENDING` | `ACTIVE` | `REJECTED` | `HIDDEN`.

---

## 004 — Warehouse & Inventory

Contract: `specs/004-warehouse-inventory/contracts/inventory-api.yaml`

### 4.0 Warehouse master CRUD

| Method | Path | Auth | Body / Notes |
|--------|------|------|--------------|
| `POST` | `/inventory/warehouses` | `inventory:slip:create` | `{ code, address?, mapUrl? }` |
| `GET` | `/inventory/warehouses` | idem | `shopId?`, `includeInactive?` |
| `GET` | `/inventory/warehouses/{warehouseId}` | idem | `shopId?` |
| `PATCH` | `/inventory/warehouses/{warehouseId}` | idem | `{ address?, mapUrl?, active? }` |
| `DELETE` | `/inventory/warehouses/{warehouseId}` | idem | Soft-delete (`active=false`) |

### 4.1 Tạo phiếu (PENDING — chưa đổi stock)

| Method | Path | Auth | Body | Success | Lỗi |
|--------|------|------|------|---------|-----|
| `POST` | `/inventory/slips` | Bearer + inventory perm | **Single:** `sku`, `quantity` (>0), `type`. **Multi-SKU:** `lines: [{ sku, quantity }, …]`, `type`. Optional `warehouseCode`, `locationNote`, `shopId` | `201` PENDING + `lines[]` | `403` SKU/kho khác shop; `400` validate / duplicate SKU |
| `GET` | `/inventory/slips` | Bearer | `status`, `page` | `200` | — |
| `GET` | `/inventory/slips/{slipId}` | Bearer | — | `200` (+ `lines[]`) | `404` |

Setup SKU: `POST /inventory/variants`.

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| `GET` | `/inventory/stocks` | `inventory:stocks:view` | VIEW_INVENTORY — `sku`, `is_low_stock`, `shopId?` (staff) |
| `GET` | `/inventory/stocks/warnings` | idem | WARN_INVENTORY — low stock |
| `POST` | `/inventory/transfers` | `inventory:transfer` | SYNC_INVENTORY — `{ sku, quantity, fromWarehouseCode, toWarehouseCode, shopId? }` |

Roles Excel: `WAREHOUSE_STAFF` (NV Kho), `CS_STAFF` (NV CSKH) đã seed + `ROLE_PERMISSIONS`.

Approve/reject: mail Resend (`INVENTORY_SLIP_APPROVED` / `INVENTORY_SLIP_REJECTED`) khi có `RESEND_API_KEY` + `MAIL_FROM` (test env vẫn chỉ enqueue).

### 4.2 Seller duyệt phiếu

| Action | Method | Path | Kết quả stock |
|--------|--------|------|----------------|
| Approve | `POST` | `/inventory/slips/{slipId}/approve` | Áp dụng **mọi line**: `IN`/`ADJUST_IN` +available; `ADJUST_OUT` trừ (thiếu → `422` rollback) + ledger / line |
| Reject | `POST` | `/inventory/slips/{slipId}/reject` | Không đổi stock |

Đã xử lý → `409`.

### 4.3 Admin duyệt phiếu

| Action | Method | Path |
|--------|--------|------|
| Approve | `POST` | `/admin/inventory/slips/{slipId}/approve` |
| Reject | `POST` | `/admin/inventory/slips/{slipId}/reject` |

Cùng luật stock/ledger như Seller; khác permission Admin/SuperAdmin.

### 4.4 Thẻ kho

| Method | Path | Query |
|--------|------|-------|
| `GET` | `/inventory/ledger` | `sku`, `from`, `to`, `page` |

---

## 005 — Order Flow

Contract: `specs/005-order-flow/contracts/order-api.yaml`

### 5.0 Cart (flow-01 entry)

| Method | Path | Auth | Body | Success | Lỗi |
|--------|------|------|------|---------|-----|
| `GET` | `/cart` | Buyer | — | Cart + items | — |
| `POST` | `/cart/items` | Buyer | `sku`, `quantity`, `selected?` | `201` item | `400` multi-shop / SKU |
| `PATCH` | `/cart/items/{itemId}` | Buyer | `quantity?`, `selected?` | `200` | `404` |
| `DELETE` | `/cart/items/{itemId}` | Buyer | — | `204` | `404` |

Cart **một shop**: thêm SKU shop khác → `400 MULTI_SHOP_CART`.

### 5.0b Address book

| Method | Path | Auth | Body | Notes |
|--------|------|------|------|-------|
| `GET` | `/addresses` | Buyer | — | List |
| `POST` | `/addresses` | Buyer | `{ line1, city, country, label?, isDefault? }` | First → default |
| `PATCH` | `/addresses/{addressId}` | Buyer | partial | — |
| `DELETE` | `/addresses/{addressId}` | Buyer | — | — |

### 5.1 Checkout

| Method | Path | Auth | Body | Success | Lỗi |
|--------|------|------|------|---------|-----|
| `POST` | `/orders/checkout` | Buyer | `useCart` + (`shippingAddress` **hoặc** `addressId`) + `paymentMethodRef` + optional `promotionId`; legacy `useCart:false` + `shopId` + `lines` | `201` + `pricing` (ship + **KM**) + reserve; burn promo budget; clear cart | `400` multi-shop / empty / address; `409` hết hàng; `503` shipping |

Hỗ trợ: `GET /orders`, `GET /orders/{orderId}`. Promo ACTIVE từ 006 áp vào total.

**Shipping (flow-01 — bắt buộc trước thanh toán):**

| Method | Path | Auth | Body | Notes |
|--------|------|------|------|-------|
| `POST` | `/shipping/quote` | Buyer | `{ shopId, address, lines[] }` | **Tạm happy path:** phí cố định `15000 VND` (`mode: HAPPY_PATH`). Khi khách cung cấp API VC → set `SHIPPING_SERVICE_URL` (+ `SHIPPING_SERVICE_API_KEY`) là tích hợp, không đổi contract FE. |
| — | checkout | — | — | Checkout gọi cùng port trước verify payment (FR-002). Quote fail → `503 SHIPPING_UNAVAILABLE`. |

**Worker (không HTTP):** PENDING > 30 ngày → auto cancel + unreserve (`OrderJobsQueue`).

Checkout atomic: quote + promo + verify payment **trước** TX; trong TX `FOR UPDATE` SKU → available→reserved → tạo đơn.

### 5.2 Vận chuyển

| Method | Path | Auth | Body | Notes |
|--------|------|------|------|-------|
| `PATCH` | `/orders/{orderId}/shipping-status` | Seller (đúng shop) / Admin | `{ status: PROCESSING \| SHIPPING \| DELIVERED }` | `DELIVERED`: consume reserved + doanh thu chờ + event commission |

### 5.3 Hủy đơn

| Ai | Method | Path | Body | Notes |
|----|--------|------|------|-------|
| Buyer/Seller | `POST` | `/orders/{orderId}/cancel` | `{ reason }` | Unreserve; **không** auto hoàn tiền |
| Admin | `POST` | `/admin/orders/{orderId}/cancel` | `{ reason }` | Toàn quyền, không cần duyệt thêm |

Không cancellable (vd đã DELIVERED) → `409`.

### 5.4 RMA

| Ai | Method | Path | Body / notes | Success | Lỗi |
|----|--------|------|--------------|---------|-----|
| Buyer tạo | `POST` | `/orders/{orderId}/rma` | `reason`, `evidenceUrls?`, `bankAccountInfo` | `201` PENDING | `403` không DELIVERED hoặc >7 ngày; `409` đã có RMA |
| Admin/KT duyệt | `POST` | `/admin/rma/{rmaId}/approve` | Gateway refund | `200` | `422` gateway fail |
| Admin/KT từ chối | `POST` | `/admin/rma/{rmaId}/reject` | `{ reason }` | `200` | — |

Sau duyệt: Seller nhập kho hàng trả qua **004** (`POST /inventory/slips` + approve).

---

## 006 — Marketing & Promotions

Contract: `specs/006-marketing-promotions/contracts/marketing-api.yaml`

### 6.1 Khuyến mãi

| Method | Path | Auth | Status khi tạo | Notes |
|--------|------|------|----------------|-------|
| `POST` | `/marketing/promotions` | Seller / Admin | Seller → `PENDING`; Admin → `ACTIVE` toàn sàn | Seller: SKU ngoài shop → `403` |
| `PATCH` | `/marketing/promotions/{promotionId}` | Bearer | — | Upsert fields |
| `GET` | `/marketing/promotions` | Bearer | — | Scope theo role |

### 6.2 Admin duyệt promo

| Method | Path | Body |
|--------|------|------|
| `GET` | `/admin/marketing/promotions/pending` | — |
| `POST` | `/admin/marketing/promotions/{promotionId}/approve` | — → ACTIVE + notify |
| `POST` | `/admin/marketing/promotions/{promotionId}/reject` | `{ reason }` bắt buộc |

### 6.3 Banner

| Method | Path | Auth | Body | Notes |
|--------|------|------|------|-------|
| `POST` | `/admin/marketing/banners` | Admin | multipart: `title`, `url`, `language` (`VI`\|`EN`), `image` | Invalidate Redis → `201` |
| `GET` | `/public/marketing/banners?lang=VI\|EN` | **Public** | — | FE refresh sau publish |

### 6.4 Media library

| Method | Path | Auth | Notes |
|--------|------|------|-------|
| `GET` | `/marketing/media/folders` | `VIEW_MKT_MAT` (Seller/Admin) | Buyer/Guest → `403` |
| `GET` | `/marketing/media/folders/{folderSlug}/download` |同上 | Stream `application/zip` |

---

## 007 — Payment & Finance

Contract: `specs/007-payment-finance/contracts/finance-api.yaml`  
(Controller thật: `src/modules/finance/controllers/*`)

### 7.1 Payout

| Method | Path | Auth | Body / notes | Success |
|--------|------|------|--------------|---------|
| `GET` | `/finance/payouts` | KT / Admin (CREATE\|APPROVE\|REPORT_VIEW) | Query `shopId`, `status`, `page` | `200` list |
| `GET` | `/finance/payouts/{payoutId}` | KT / Admin | — | `200` detail; `404` |
| `POST` | `/finance/payouts` | Accounting create | `shopId`, `startDate`, `endDate` → net = revenue − fees − shipping | `201` PENDING; `400` net≤0 |
| `POST` | `/finance/payouts/{payoutId}/approve` | Admin approve | Gateway transfer | `200` COMPLETED / TRANSFER_FAILED |
| `POST` | `/finance/payouts/{payoutId}/reject` | Admin | `{ reason? }` | `200` REJECTED |
| `POST` | `/finance/payouts/{payoutId}/retry-transfer` | Admin | Khi TRANSFER_FAILED | `200` |

### 7.2 Config tài chính (dual-control)

| Method | Path | Ai | Notes |
|--------|------|-----|-------|
| `GET` | `/finance/config/live` | Auth | Secrets masked |
| `GET` | `/finance/config/pending` | Auth | Pending masked |
| `POST` | `/finance/config/pending` | Super Admin | Encrypt API/Secret → chờ duyệt |
| `POST` | `/finance/config/pending/apply` | Accounting | Áp dụng toàn sàn |
| `POST` | `/finance/config/pending/discard` | Accounting | Hủy pending |
| `POST` | `/finance/config/commission-overrides` | Admin | `{ userId, commissionPercent }` |

### 7.3 Landing cost

| Method | Path | Body | Response |
|--------|------|------|----------|
| `POST` | `/finance/landing-cost` | items (giá, VC, thuế, phí, KM…) | Breakdown + `finalAmount` = gốc+VC+thuế+đóng gói−KM (floor 0) |

### 7.4 Transactions / export

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/finance/transactions?startDate=&endDate=&page=` | Scope: BUYER=self; SELLER=shop; ADMIN/KT=all |
| `POST` | `/finance/reports/export` | `{ startDate, endDate, format: EXCEL\|CSV }` → job async |
| `GET` | `/finance/reports/export/{jobId}` | Poll; `COMPLETED` → `downloadUrl` |

---

## 008 — Internal Admin & Compliance

Contract: `specs/008-internal-admin-compliance/contracts/admin-api.yaml`

### 8.1 Staff & phân quyền

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/admin/staff` | Admin → `PENDING`; Super Admin → ACTIVE ngay. Admin gán quyền Super → `403` |
| `GET` | `/admin/staff` | List |
| `PATCH` | `/admin/staff/{id}` | Admin → pending change; Super Admin → apply + force logout |
| `POST` | `/admin/staff/{id}/approve` | Super Admin duyệt PENDING |

### 8.2 Audit logs

| Method | Path | Query | Notes |
|--------|------|-------|-------|
| `GET` | `/admin/audit-logs` | `from`, `to`, `accountName`, `ip`, `action`, `page` | Role KT/Admin/SA. BR_01: chỉ đọc |

### 8.3 Backup (async)

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/admin/backups` | Super Admin; `{ backupType: FULL\|PARTIAL }` → `202` |
| `GET` | `/admin/backups/{id}` | Poll progress + download link |

### 8.4 Ẩn danh PII (không DELETE vật lý)

| Method | Path | Ai | Status |
|--------|------|-----|--------|
| `POST` | `/admin/deletion-requests` | Tạo yêu cầu | `OPEN` |
| `POST` | `/admin/deletion-requests/{id}/review` | Admin escalate | `ESCALATED` |
| `POST` | `/admin/deletion-requests/{id}/execute` | Super Admin | Anonymize Users/Addresses → `200`; chưa escalate → `409` |

---

## 009 — MLM & Wallet

Contract: `specs/009-mlm-wallet/contracts/mlm-wallet-api.yaml`

### 9.1 MLM

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/mlm/me/affiliate-link` | URL `?ref=` |
| `GET` | `/mlm/me/network?depth=&page=` | BR_02: chỉ cây mình |
| `GET` | `/mlm/me/commission-stats` | Tổng quan mạng |
| `GET` | `/mlm/leaderboard` | **Public** VIEW_LEADERBD — xếp hạng theo tổng HH |

### 9.2 Ví + PIN cấp 2

| Method | Path | Body | Success |
|--------|------|------|---------|
| `GET` | `/wallet/me` | — | `availableBalance`, `frozenBalance`, `currency` |
| `POST` | `/admin/wallet/adjust` | `{ userId, amount, reason }` | ADJUST_POINTS — credit/debit + audit (`wallet:adjust`) |
| `POST` | `/wallet/pin/request-otp` | `{ channel?: SMS\|EMAIL }` | `202` |
| `POST` | `/wallet/pin/setup` | `{ otp, pin, confirmPin }` (6 số) | `200`; OTP/PIN mismatch → `400` |

### 9.3 P2P

| Method | Path | Notes |
|--------|------|-------|
| `GET` | `/wallet/p2p/recipient?query=` | ID hoặc SĐT → tên; `404` |
| `POST` | `/wallet/p2p/transfer` | `{ recipientId, amount, pin }` → lock + OUT/IN; PIN/số dư sai → `400` |

### 9.4 Rút tiền

| Method | Path | Ai | Effect |
|--------|------|-----|--------|
| `GET` | `/wallet/withdrawals` | User (own) | List yêu cầu rút của mình |
| `POST` | `/wallet/withdrawals` | User | PIN OK → available→frozen, `PENDING` → `201` |
| `POST` | `/wallet/withdrawals/{id}/approve` | Admin/KT | → `APPROVED` |
| `POST` | `/wallet/withdrawals/{id}/reject` | Admin/KT | Unfreeze → REJECTED |
| `POST` | `/wallet/withdrawals/{id}/pay` | KT/SA | Bank API → COMPLETED hoặc PAY_FAILED + unfreeze |

---

## 010 — Commission

Contract: `specs/010-commission-calculation/contracts/commission-api.yaml`

### 10.1 Thưởng giới thiệu (event-driven)

**Không có HTTP webhook.** Trigger:

```http
PATCH /api/v1/orders/{orderId}/shipping-status
{ "status": "DELIVERED" }
```

→ event `order.delivered` → nếu GMV ≥ ngưỡng (2,000) → credit `REFERRAL` cho Upline 1 theo rank (max 10% cấp 6+).  
Clawback qua RMA approve / cancel sau delivered.

### 10.2 Chốt tháng (differential + streak + global fund)

Một job bao gồm cả 3 nhánh flowchart:

| Method | Path | Notes |
|--------|------|-------|
| `POST` | `/admin/commission/closes/{periodKey}/run` | VD `2026-07` → queue → `202` |
| `GET` | `/admin/commission/closes` | Lịch sử run |
| `GET` | `/admin/commission/ranks` | Bảng % rank |
| `PUT` | `/admin/commission/ranks` | `{ ranks: [...] }` |

### 10.3 User đọc hoa hồng

| Method | Path | Query |
|--------|------|-------|
| `GET` | `/commission/me/summary` | — |
| `GET` | `/commission/me/credits` | `type`, `periodKey`, `page` |

`type`: `REFERRAL` | `DIFFERENTIAL` | `STREAK` | `GLOBAL_FUND` | `REFERRAL_CLAWBACK`

---

## Cheat sheet theo role

| Role | Flow chính cần gọi |
|------|-------------------|
| **Guest** | Listing, public banners, register/sign-in |
| **Buyer** | Profile, shop apply, checkout, orders, RMA, finance transactions (self), wallet PIN/P2P/withdraw, MLM link |
| **Seller** | Products, inventory slips, shipping-status, promotions (PENDING), media library, finance (shop) |
| **Accounting** | Payout create, finance config apply/discard, RMA approve, withdrawal approve/pay, audit, commission close |
| **Admin** | Shop/product approve, users lock, staff PENDING, inventory admin, payout approve, marketing banners |
| **Super Admin** | Staff approve, backups, PII execute, finance config submit, commission ranks |

---

## Endpoint không phải HTTP

| Nghiệp vụ | Cơ chế |
|-----------|--------|
| PENDING order > 30 ngày | Worker / `OrderJobsQueue` |
| Mail OTP / lock notify | Mail queue (memory \| BullMQ) |
| Report export / backup | Async job + poll `GET .../{jobId}` |
| Month-end commission | `POST .../closes/{periodKey}/run` → BullMQ worker |
| Referral bonus | Event `order.delivered` (sau shipping DELIVERED) |

---

## Nguồn tham chiếu

| Feature | OpenAPI | Flows PNG |
|---------|---------|-----------|
| 001 | `specs/001-user-account/contracts/auth-api.yaml` | `specs/001-user-account/flow-*.png` |
| 002 | `specs/002-shop-onboarding/contracts/shop-api.yaml` | `specs/002-shop-onboarding/flow-*.png` |
| 003 | `specs/003-product-listing/contracts/product-api.yaml` | `specs/003-product-listing/flow-*.png` |
| 004 | `specs/004-warehouse-inventory/contracts/inventory-api.yaml` | `specs/004-warehouse-inventory/flow-*.png` |
| 005 | `specs/005-order-flow/contracts/order-api.yaml` | `specs/005-order-flow/flow-*.png` |
| 006 | `specs/006-marketing-promotions/contracts/marketing-api.yaml` | `specs/006-marketing-promotions/flow-*.png` |
| 007 | `specs/007-payment-finance/contracts/finance-api.yaml` | `specs/007-payment-finance/flow-*.png` |
| 008 | `specs/008-internal-admin-compliance/contracts/admin-api.yaml` | `specs/008-internal-admin-compliance/flow-*.png` |
| 009 | `specs/009-mlm-wallet/contracts/mlm-wallet-api.yaml` | `specs/009-mlm-wallet/flow-*.png` |
| 010 | `specs/010-commission-calculation/contracts/commission-api.yaml` | `specs/010-commission-calculation/flow-*.png` |

Swagger UI (khi BE chạy): `http://localhost:3000/docs`  
Full OpenAPI JSON (codegen): [`openapi.json`](./openapi.json) — regenerate bằng `pnpm openapi:export`.

---

## Endpoint phụ / OpenAPI gaps đã đóng

Các endpoint list/detail / setup từng thiếu so với màn FE hoặc drift YAML — đã có trên controller + contract:

| Endpoint | Ghi chú |
|----------|---------|
| `GET /finance/payouts` | List payout (scoped permission) |
| `GET /finance/payouts/{payoutId}` | Chi tiết payout |
| `GET /wallet/withdrawals` | List withdrawal của user |
| `POST/GET/PATCH/DELETE /inventory/warehouses` | Warehouse master CRUD |
| `POST /inventory/variants` | Setup variant tồn |
| `POST /finance/config/commission-overrides` | Thay `PUT .../overrides/{userId}` (YAML cũ) |
| `GET /finance/config/live` | Live config (không còn path lệch) |

### Persistence local thật

Xem [`local-real-stack.md`](./local-real-stack.md): `PERSISTENCE_MODE=prisma` + Redis + MinIO. Seed admin mặc định `admin@example.com` / `Admin123!`.