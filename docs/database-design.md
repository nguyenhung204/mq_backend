# Database Design — MQ Backend

## 1. Tổng quan

- **DBMS**: PostgreSQL 16
- **ORM**: TypeORM 0.3.27
- **Strategy**: Code-first (Entity → Migration)
- **Naming convention**: snake_case cho table/column, PascalCase cho entity class

---

## 2. ERD Tổng quan

```mermaid
erDiagram
    USERS ||--o{ SHOPS : "owns (seller)"
    USERS ||--o{ ORDERS : "places (buyer)"
    USERS ||--o{ WALLETS : "has one"
    USERS ||--o{ MLM_CLOSURE : "sponsor/descendant"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ DSAR_REQUESTS : "submits"

    SHOPS ||--o{ PRODUCTS : "lists"
    SHOPS ||--o{ WAREHOUSES : "manages"
    SHOPS ||--o{ ORDERS : "fulfills"
    SHOPS ||--o{ SELLER_SETTLEMENTS : "receives"

    PRODUCTS ||--o{ VARIANTS : "has"
    PRODUCTS ||--o{ PRODUCT_REVIEWS : "reviewed"

    CATEGORIES ||--o{ PRODUCTS : "classifies"

    WAREHOUSES ||--o{ WAREHOUSE_INVENTORY : "stores"
    VARIANTS ||--o{ WAREHOUSE_INVENTORY : "stocked in"
    WAREHOUSES ||--o{ INVENTORY_SLIPS : "records"
    WAREHOUSES ||--o{ INVENTORY_TRANSFERS : "source/dest"

    ORDERS ||--o{ ORDER_ITEMS : "contains"
    ORDERS ||--o{ ORDER_STATUS_HISTORY : "tracks"
    ORDERS ||--o{ RMA_REQUESTS : "may have"
    ORDERS ||--o{ SELLER_SETTLEMENTS : "settles"

    WALLETS ||--o{ WALLET_TRANSACTIONS : "logs"
    WALLETS ||--o{ PAYOUT_REQUESTS : "requests"

    MLM_CLOSURE ||--o{ COMMISSION_LEDGER : "earns"
    COMMISSION_LEDGER ||--o{ MONTHLY_VOLUME_SNAPSHOTS : "aggregates"

    PROMOTIONS ||--o{ ORDERS : "applied to"
    BANNERS }o--|| MARKETING_FOLDERS : "belongs to"
```

---

## 3. Entity Details

### 3.1 Users

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK, auto-gen | |
| `email` | VARCHAR(320) | UNIQUE, NOT NULL | Email đăng nhập |
| `password_hash` | VARCHAR(255) | NOT NULL | Argon2 hash |
| `full_name` | VARCHAR(200) | NULLABLE | Tên hiển thị |
| `avatar_url` | VARCHAR(2048) | NULLABLE | URL avatar trên MinIO |
| `status` | VARCHAR(20) | DEFAULT 'ACTIVE' | ACTIVE/PENDING/LOCKED/DELETED |
| `roles` | TEXT (simple-array) | NOT NULL | Mảng role: BUYER,SELLER,ADMIN... |
| `pending_roles` | TEXT | NULLABLE | Roles chờ duyệt (dual-control) |
| `shop_id` | UUID | NULLABLE, INDEX | Shop staff thuộc về |
| `referrer_id` | UUID | NULLABLE, INDEX | Upline MLM trực tiếp (F1) |
| `referral_code` | VARCHAR(16) | UNIQUE, NULLABLE | Mã giới thiệu 8 ký tự |
| `wallet_pin_hash` | VARCHAR(255) | NULLABLE | PIN bảo mật ví (level-2 auth) |
| `mlm_rank` | SMALLINT | DEFAULT 0 | Cấp bậc MLM (0=chưa NPP) |
| `referral_rate_override` | DECIMAL(7,4) | NULLABLE | Override % hoa hồng (max 10%) |
| `consecutive_qualifying_months` | INT | DEFAULT 0 | Tháng liên tiếp đạt KPI |
| `created_at` | TIMESTAMPTZ | auto | |
| `updated_at` | TIMESTAMPTZ | auto | |

**Business Rules:**
- Email là unique, dùng làm login identifier
- `referrer_id` chỉ set 1 lần khi đăng ký, không thay đổi
- `mlm_rank = 0` nghĩa là chưa trở thành Nhà phân phối
- `roles` lưu dạng comma-separated text (TypeORM simple-array)

---

### 3.2 Shops

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `owner_id` | UUID | FK → users, UNIQUE | Seller sở hữu |
| `name` | VARCHAR(200) | NOT NULL | Tên shop |
| `slug` | VARCHAR(200) | UNIQUE | URL-friendly name |
| `description` | TEXT | NULLABLE | Mô tả shop |
| `logo_url` | VARCHAR(2048) | NULLABLE | Logo trên MinIO |
| `banner_url` | VARCHAR(2048) | NULLABLE | Banner trên MinIO |
| `status` | VARCHAR(20) | DEFAULT 'PENDING' | PENDING/APPROVED/REJECTED |
| `phone` | VARCHAR(20) | NULLABLE | SĐT liên hệ |
| `address` | TEXT | NULLABLE | Địa chỉ |
| `documents` | JSONB | NULLABLE | Giấy tờ đăng ký kinh doanh |
| `created_at` | TIMESTAMPTZ | auto | |
| `updated_at` | TIMESTAMPTZ | auto | |

**Business Rules:**
- Mỗi Seller chỉ có 1 shop (1:1 via unique owner_id)
- Shop phải được ADMIN/SUPER_ADMIN approve trước khi bán hàng
- Staff (WAREHOUSE/CS/ACCOUNTANT) thuộc về shop qua `users.shop_id`

---

### 3.3 Products

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `shop_id` | UUID | FK → shops, INDEX | Shop sở hữu |
| `category_id` | UUID | FK → categories, INDEX | Danh mục |
| `name` | VARCHAR(500) | NOT NULL | Tên sản phẩm |
| `slug` | VARCHAR(500) | UNIQUE | URL slug |
| `description` | TEXT | NULLABLE | Mô tả chi tiết |
| `price` | DECIMAL(12,2) | NOT NULL | Giá bán (TWD) |
| `compare_at_price` | DECIMAL(12,2) | NULLABLE | Giá gốc (hiện giảm giá) |
| `sku` | VARCHAR(100) | NULLABLE | Mã SKU |
| `status` | VARCHAR(20) | DEFAULT 'DRAFT' | DRAFT/PENDING/ACTIVE/REJECTED/ARCHIVED |
| `images` | JSONB | DEFAULT '[]' | Mảng URL ảnh |
| `attributes` | JSONB | NULLABLE | Thuộc tính tùy chỉnh |
| `created_at` | TIMESTAMPTZ | auto | |
| `updated_at` | TIMESTAMPTZ | auto | |

**Business Rules:**
- Product DRAFT → PENDING (seller submit) → ACTIVE (admin approve) → ARCHIVED
- Khi product bị REJECT, seller có thể chỉnh sửa rồi submit lại
- `price` tính bằng TWD (New Taiwan Dollar)

---

### 3.4 Categories

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `name` | VARCHAR(200) | NOT NULL | Tên danh mục |
| `slug` | VARCHAR(200) | UNIQUE | URL slug |
| `parent_id` | UUID | NULLABLE, self-ref | Danh mục cha (tree) |
| `image_url` | VARCHAR(2048) | NULLABLE | Ảnh đại diện |
| `sort_order` | INT | DEFAULT 0 | Thứ tự hiển thị |
| `created_at` | TIMESTAMPTZ | auto | |

---

### 3.5 Warehouse & Inventory

#### Warehouse

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `shop_id` | UUID | FK → shops | Shop sở hữu |
| `name` | VARCHAR(200) | NOT NULL | Tên kho |
| `address` | TEXT | NULLABLE | Địa chỉ kho |
| `is_default` | BOOLEAN | DEFAULT false | Kho mặc định |

#### Variant

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `product_id` | UUID | FK → products | Sản phẩm gốc |
| `sku` | VARCHAR(100) | UNIQUE | SKU variant |
| `name` | VARCHAR(300) | NOT NULL | Tên biến thể (size, color...) |
| `price` | DECIMAL(12,2) | NOT NULL | Giá variant |
| `attributes` | JSONB | NULLABLE | Thuộc tính variant |

#### WarehouseInventory

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `warehouse_id` | UUID | FK → warehouses | Kho |
| `variant_id` | UUID | FK → variants | Variant |
| `available` | INT | DEFAULT 0 | Số lượng khả dụng |
| `reserved` | INT | DEFAULT 0 | Đã reserve (đang checkout) |
| `damaged` | INT | DEFAULT 0 | Hàng hỏng |

**UNIQUE constraint**: (warehouse_id, variant_id)

#### StockLedger

Ghi lại mọi thay đổi tồn kho (append-only audit trail).

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `warehouse_id` | UUID | FK | Kho |
| `variant_id` | UUID | FK | Variant |
| `delta` | INT | NOT NULL | Thay đổi (+/-) |
| `reason` | VARCHAR | NOT NULL | STOCK_IN/SALE/CANCEL/TRANSFER/ADJUST |
| `reference_id` | UUID | NULLABLE | Order/Slip/Transfer ID |
| `created_at` | TIMESTAMPTZ | auto | |

---

### 3.6 Orders

#### Order

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `buyer_id` | UUID | FK → users | Người mua |
| `shop_id` | UUID | FK → shops | Shop thực hiện |
| `status` | VARCHAR(20) | NOT NULL | OrderStatus enum |
| `payment_method` | VARCHAR(10) | NOT NULL | COD / MOCK |
| `subtotal` | DECIMAL(12,2) | NOT NULL | Tổng tiền hàng |
| `shipping_fee` | DECIMAL(12,2) | DEFAULT 0 | Phí ship |
| `discount` | DECIMAL(12,2) | DEFAULT 0 | Giảm giá |
| `total` | DECIMAL(12,2) | NOT NULL | Tổng thanh toán |
| `shipping_address` | JSONB | NOT NULL | Địa chỉ giao hàng |
| `note` | TEXT | NULLABLE | Ghi chú |
| `cancelled_by` | UUID | NULLABLE | Ai cancel |
| `cancel_reason` | TEXT | NULLABLE | Lý do cancel |
| `created_at` | TIMESTAMPTZ | auto | |
| `updated_at` | TIMESTAMPTZ | auto | |

#### OrderItem

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `order_id` | UUID | FK → orders | Đơn hàng |
| `variant_id` | UUID | FK → variants | Variant đã mua |
| `product_name` | VARCHAR(500) | NOT NULL | Snapshot tên SP |
| `variant_name` | VARCHAR(300) | NULLABLE | Snapshot tên variant |
| `price` | DECIMAL(12,2) | NOT NULL | Giá tại thời điểm mua |
| `quantity` | INT | NOT NULL | Số lượng |

#### OrderStatusHistory

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `order_id` | UUID | FK | Đơn hàng |
| `from_status` | VARCHAR(20) | NULLABLE | Trạng thái trước |
| `to_status` | VARCHAR(20) | NOT NULL | Trạng thái sau |
| `changed_by` | UUID | FK → users | Người thay đổi |
| `note` | TEXT | NULLABLE | Ghi chú |
| `created_at` | TIMESTAMPTZ | auto | |

**Order Status Flow:**

```mermaid
stateDiagram-v2
    [*] --> PENDING: COD checkout
    [*] --> PAID: MOCK checkout
    PENDING --> CONFIRMED: Seller confirm
    PAID --> CONFIRMED: Seller confirm
    CONFIRMED --> PACKED: Đóng gói
    PACKED --> SHIPPED: Giao vận chuyển
    SHIPPED --> DELIVERED: Giao thành công
    
    PENDING --> CANCELLED: Cancel
    PAID --> CANCELLED: Cancel
    CONFIRMED --> CANCELLED: Cancel
    PACKED --> CANCELLED: Cancel
    
    DELIVERED --> REFUND_APPROVED: RMA approved
    REFUND_APPROVED --> REFUNDED: Hoàn tiền xong
```

---

### 3.7 RMA (Return Merchandise Authorization)

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `order_id` | UUID | FK → orders | Đơn hàng liên quan |
| `buyer_id` | UUID | FK → users | Người yêu cầu |
| `shop_id` | UUID | FK → shops | Shop |
| `status` | VARCHAR(32) | DEFAULT `REQUESTED` | Xem state machine dưới |
| `reason` | TEXT | NOT NULL | Lý do trả hàng |
| `bank_info` | JSON | NOT NULL | STK hoàn tiền buyer |
| `evidence_urls` | JSON | DEFAULT `[]` | Minh chứng tạo RMA |
| `return_tracking_*` | … | | Buyer → seller return ship |
| `inspection_note` / `dispute_*` | … | | Kiểm hàng / khiếu nại |
| `refund_proof_*` | … | | Minh chứng CK hoàn (seller) |
| `goods_return_*` | … | | Seller gửi hàng lại buyer |
| `status_changed_at` / `escalated_at` | TIMESTAMPTZ | | SLA clocks |

**Statuses (seller-first):**  
`REQUESTED` → `APPROVED`/`REJECTED` → `RETURN_SHIPPED` → `RETURN_RECEIVED` → `REFUND_PENDING`/`RETURN_REJECTED` → (`DISPUTED`) → `REFUND_SENT`/`GOODS_RETURN_*` → `COMPLETED`/`CLOSED`.

**Business Rule**: Chỉ tạo RMA khi order DELIVERED trong vòng 7 ngày. Tiền hoàn ngoài app; uphold reject bắt buộc trả hàng lại buyer trước khi `CLOSED`.

---

### 3.8 Seller Settlement

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `order_id` | UUID | FK → orders | Đơn hàng |
| `shop_id` | UUID | FK → shops | Shop nhận |
| `amount` | DECIMAL(12,2) | NOT NULL | Số tiền settlement |
| `platform_fee` | DECIMAL(12,2) | NOT NULL | Phí sàn |
| `status` | VARCHAR(20) | NOT NULL | PENDING/COMPLETED |
| `created_at` | TIMESTAMPTZ | auto | |

---

### 3.9 Wallet

#### Wallet

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `user_id` | UUID | FK → users, UNIQUE | 1 user = 1 wallet |
| `balance` | DECIMAL(14,2) | DEFAULT 0 | Số dư khả dụng |
| `frozen` | DECIMAL(14,2) | DEFAULT 0 | Đang đóng băng (chờ rút) |
| `currency` | VARCHAR(5) | DEFAULT 'TWD' | Đơn vị tiền tệ |
| `created_at` | TIMESTAMPTZ | auto | |

> Bất biến số dư: `balance = available + frozen` (rút tiền ghi OUT hai lần: freeze rồi complete, nên KHÔNG dùng ΣIN − ΣOUT). Migration `1724500000000-WalletBalanceNonNegativeCheck` thêm `chk_wallets_balances_non_negative CHECK (available_balance >= 0 AND frozen_balance >= 0) NOT VALID` (không quét/đổi dữ liệu cũ; có thể `VALIDATE CONSTRAINT` sau khi kiểm tra không còn dòng âm). **Đã thay (MQ-04):** migration `1724840000000` bỏ CHECK này, chỉ giữ `chk_wallets_frozen_non_negative`; `available` âm được khi thu hồi hoa hồng.

#### WalletTransaction

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `wallet_id` | UUID | FK → wallets | Ví |
| `direction` | VARCHAR(3) | NOT NULL | IN / OUT |
| `amount` | DECIMAL(14,2) | NOT NULL | Số tiền |
| `reason` | VARCHAR(30) | NOT NULL | P2P/REFERRAL/TEAM/GLOBAL/ADJUST/.../LOYALTY (chỉ khi bật, MQ-08) |
| `reference_id` | UUID | NULLABLE | ID tham chiếu (order, commission...) |
| `note` | TEXT | NULLABLE | Ghi chú |
| `created_at` | TIMESTAMPTZ | auto | |

#### PayoutRequest

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `user_id` | UUID | FK → users | Người yêu cầu |
| `amount` | DECIMAL(14,2) | NOT NULL | Số tiền rút |
| `status` | VARCHAR(20) | DEFAULT 'PENDING' | PENDING/APPROVED/PROCESSING/COMPLETED/REJECTED/PAY_FAILED/PAID_UNRECONCILED (không có CHECK; PROCESSING = đã claim trước khi gọi cổng, PAID_UNRECONCILED = cổng đã chi nhưng quyết toán ví lỗi, có `gateway_ref`) |
| `bank_info` | JSONB | NOT NULL | Thông tin ngân hàng |
| `created_at` | TIMESTAMPTZ | auto | |
| `processed_at` | TIMESTAMPTZ | NULLABLE | Thời điểm xử lý |

---

### 3.10 MLM (Multi-Level Marketing)

#### MlmClosure (Closure Table pattern)

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `ancestor_id` | UUID | FK → users | Upline |
| `descendant_id` | UUID | FK → users | Downline |
| `depth` | INT | NOT NULL | Khoảng cách (1=F1, 2=F2...) |

**UNIQUE constraint**: (ancestor_id, descendant_id)

**Index**: (descendant_id, depth) — query upline chain nhanh

#### MlmRankConfig

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `rank` | SMALLINT | UNIQUE | Cấp bậc (1-10) |
| `name` | VARCHAR(100) | NOT NULL | Tên cấp (NPP, NPP Bạc...) |
| `referral_rate` | DECIMAL(7,4) | NOT NULL | % hoa hồng referral |
| `team_rate` | DECIMAL(7,4) | DEFAULT 0 | % hoa hồng team |

---

### 3.11 Commission

#### CommissionLedger

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `user_id` | UUID | FK → users | Người nhận commission |
| `order_id` | UUID | FK → orders, NULLABLE | Đơn hàng trigger |
| `type` | VARCHAR(20) | NOT NULL | REFERRAL/TEAM/GLOBAL/LOYALTY (chỉ khi bật, MQ-08) |
| `amount` | DECIMAL(14,2) | NOT NULL | Số tiền |
| `status` | VARCHAR(20) | DEFAULT 'PENDING' | PENDING/CREDITED/VOID |
| `month` | VARCHAR(7) | NULLABLE | YYYY-MM (cho monthly) |
| `created_at` | TIMESTAMPTZ | auto | |

> `commission_ledger.meta` (jsonb) mang `points` (PTS đã cộng ví), `fxRateTwdUsd`, `pointUsdValue`; khi đảo thiếu số dư: `reversalPending`, `reversalPendingReason`, `reversalPendingAt`, `reversalAttempts`. Lệnh đảo: dòng VOID `REVERSE:<idempotency_key>` + giao dịch ví OUT (`ref_type = commission_ledger_reverse`) bằng đúng số `points`. Đơn vào kỳ đã chốt: bản ghi `audit_logs` với `action = 'commission.late_order'` (không có bảng mới).

#### MonthlyVolumeSnapshot

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `user_id` | UUID | FK → users | User |
| `month` | VARCHAR(7) | NOT NULL | YYYY-MM |
| `personal_volume` | DECIMAL(14,2) | DEFAULT 0 | Doanh số cá nhân |
| `team_volume` | DECIMAL(14,2) | DEFAULT 0 | Doanh số team |

---

### 3.12 Marketing

#### Promotion

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `shop_id` | UUID | FK → shops, NULLABLE | NULL = platform-wide |
| `name` | VARCHAR(200) | NOT NULL | Tên chương trình |
| `type` | VARCHAR(20) | NOT NULL | PERCENT/FIXED/FREE_SHIP |
| `scope` | VARCHAR(20) | NOT NULL | PRODUCT/CATEGORY/ORDER |
| `value` | DECIMAL(12,2) | NOT NULL | Giá trị giảm |
| `min_order` | DECIMAL(12,2) | NULLABLE | Đơn tối thiểu |
| `max_discount` | DECIMAL(12,2) | NULLABLE | Giảm tối đa |
| `start_date` | TIMESTAMPTZ | NOT NULL | Bắt đầu |
| `end_date` | TIMESTAMPTZ | NOT NULL | Kết thúc |
| `status` | VARCHAR(20) | DEFAULT 'DRAFT' | DRAFT/ACTIVE/EXPIRED |

#### Banner

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `title` | VARCHAR(200) | NOT NULL | Tiêu đề |
| `image_url` | VARCHAR(2048) | NOT NULL | URL ảnh |
| `link` | VARCHAR(2048) | NULLABLE | Link khi click |
| `sort_order` | INT | DEFAULT 0 | Thứ tự |
| `is_active` | BOOLEAN | DEFAULT true | Hiển thị? |
| `folder_id` | UUID | FK, NULLABLE | Folder phân loại |

---

### 3.13 Reviews

#### ProductReview

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `product_id` | UUID | FK → products | Sản phẩm |
| `user_id` | UUID | FK → users | Người đánh giá |
| `order_id` | UUID | FK → orders | Đơn hàng liên quan |
| `rating` | SMALLINT | NOT NULL, 1-5 | Số sao |
| `comment` | TEXT | NULLABLE | Nội dung review |
| `images` | JSONB | DEFAULT '[]' | Ảnh đính kèm |
| `status` | VARCHAR(20) | DEFAULT 'VISIBLE' | VISIBLE/HIDDEN |
| `created_at` | TIMESTAMPTZ | auto | |

#### ProductReviewReply

| Field | Type | Constraints | Mô tả |
|-------|------|-------------|--------|
| `id` | UUID | PK | |
| `review_id` | UUID | FK → product_reviews | Review gốc |
| `user_id` | UUID | FK → users | Người trả lời (seller/admin) |
| `content` | TEXT | NOT NULL | Nội dung reply |
| `created_at` | TIMESTAMPTZ | auto | |

---

## 4. Indexing Strategy

| Table | Index | Columns | Loại |
|-------|-------|---------|------|
| users | email_unique | email | UNIQUE |
| users | referral_code_unique | referral_code | UNIQUE |
| users | idx_users_referrer | referrer_id | BTREE |
| users | idx_users_shop | shop_id | BTREE |
| shops | slug_unique | slug | UNIQUE |
| shops | owner_unique | owner_id | UNIQUE |
| products | slug_unique | slug | UNIQUE |
| products | idx_products_shop | shop_id | BTREE |
| products | idx_products_category | category_id | BTREE |
| warehouse_inventory | uq_wh_variant | (warehouse_id, variant_id) | UNIQUE |
| orders | idx_orders_buyer | buyer_id | BTREE |
| orders | idx_orders_shop | shop_id | BTREE |
| orders | idx_orders_status | status | BTREE |
| mlm_closure | uq_ancestor_descendant | (ancestor_id, descendant_id) | UNIQUE |
| mlm_closure | idx_descendant_depth | (descendant_id, depth) | BTREE |
| commission_ledger | idx_commission_user_month | (user_id, month) | BTREE |
| wallet_transactions | idx_wallet_tx | wallet_id | BTREE |

---

## 5. Migration Strategy

- **Development**: `TYPEORM_SYNC=true` cho phép auto-sync schema
- **Production**: `TYPEORM_SYNC=false`, chạy migration files trong `src/database/migrations/`
- TypeORM `migrationsRun: true` tự chạy pending migrations khi app start
- Script: `pnpm db:sync` — sync schema thủ công (dev only)
- Phase 2 (builder A): `1724500000000-WalletBalanceNonNegativeCheck` (CHECK NOT VALID, idempotent, `down()` bỏ constraint). Không có bảng/cột mới nào khác; trạng thái payout mới (`PROCESSING`, `PAID_UNRECONCILED`) nằm trong cột `varchar(20)` hiện có. `deploy/initdb` cần thêm constraint tương ứng (xem build-report).
- Phase 2 (builder B): `1724600000000-OrderRefundObligations` (bảng `order_refund_obligations`: id, order_id UNIQUE, amount numeric(14,2), currency, reason, created_by, status OPEN, created_at; index `(status, created_at)`; `down()` drop bảng) và `1724610000000-StockLedgerSlipItemUnique` (unique `uq_stock_ledger_slip_item_type` trên `(slip_item_id, type)` — không chỉ `slip_item_id` vì chuyển kho có cả TRANSFER_OUT và TRANSFER_IN cùng item; migration kiểm trùng trước, nếu có trùng thì bỏ qua và `RAISE NOTICE`, không đổi dữ liệu). `deploy/initdb` cần thêm bảng và index tương ứng.
- Phase 3 (builder C): `1724620000000-RmaRefundAmount` (`rma_requests.refund_amount numeric(14,2) NULL`, `refund_currency varchar(8) NULL`; set from `orders.total`/`orders.currency` at approve, filled at refund-sent for legacy rows; record only, no wallet movement; `down()` drops both columns) and `1724630000000-WashTradingFlags` (table `wash_trading_flags`: id, order_id, buyer_id, shop_id, seller_id, rule varchar(40), details jsonb, created_at; UNIQUE `(order_id, rule)`; index on `created_at`; `down()` drops the table). `bank_info` columns keep their type (jsonb / simple-json); the value is now an encryption envelope or legacy plaintext (see security.md 10c), no migration. `deploy/initdb` needs the two columns and the new table.

### 3.14 CR 11/11 phase A (additive, migrations 1724700000000 .. 1724730000000)

| Object | Definition |
|--------|-----------|
| `system_settings` | `key varchar(64)` PK, `value jsonb` NULL, `updated_by uuid` NULL, `updated_at timestamptz`. A missing row means the registry default. |
| `system_settings_history` | `id uuid` PK, `key`, `old_value jsonb`, `new_value jsonb`, `changed_by uuid`, `reason text`, `at timestamptz`; index `(key, at)`. **Append-only**: trigger `trg_system_settings_history_append_only` rejects UPDATE and DELETE. |
| `order_proof_files.notice_before_30d_at`, `notice_before_15d_at` | timestamptz NULL, R7 notice stamps for payment kinds (`notice_30_at` / `notice_45_at` stay for RMA files). |
| `orders.stale_bill_reminded_on` | date NULL, last Asia/Taipei day the seller got the R5 reminder (atomic claim). |
| `backups.scheduled` | boolean NOT NULL DEFAULT false, set by the daily job. |
| `backups.pruned_at` | timestamptz NULL, the stored file of an old scheduled backup was deleted (the row stays; `storage_key` becomes NULL). |
| Unchanged, not used | `users.consecutive_qualifying_months`, `users.last_loyalty_qualified_month` (kept with their old data; MQ-08 works the chain out from the orders). |

`deploy/initdb` is NOT updated by this job (outside the allowed scope): it needs the two tables, the trigger function/trigger, the 5 new columns and the index above to match (see deployment.md section 15).

### 3.15 CR 11/11 phase A2 (additive, migrations 1724740000000, 1724750000000)

| Object | Definition |
|--------|-----------|
| `dividend_rates` | `id uuid` PK, `seq bigserial` (unique), `rate_bps int` CHECK 0..10000, `effective_date date`, `reason text`, `created_by uuid`, `created_at`; index `(effective_date, seq)`. Trigger `trg_dividend_rates_guard`: INSERT with `effective_date` < today (Asia/Taipei) is rejected, UPDATE/DELETE are rejected. |
| `dividend_slot_entries` | `id uuid` PK, `seq bigserial` (unique), `user_id uuid`, `quarter varchar(6)` CHECK `^\d{4}Q[1-4]$`, `slots int` CHECK >= 0, `expires_at timestamptz` NULL, `kind` in (SET, TRANSFER_OUT, TRANSFER_IN), `transfer_id uuid`, `counterparty_user_id uuid` (both set for transfer legs and only for them), `reason text`, `created_by uuid`, `created_at`; indexes `(user_id, quarter, seq)`, `(transfer_id)`. **Append-only**: trigger `trg_dividend_slot_entries_append_only`. |
| `orders.payment_reuploaded_at` | timestamptz NULL (migration 1724770000000): stamped by a buyer re-upload of a bill that carried a rejection (seller or staff); restarts the stale-bill clock. |
| `rma_requests.refund_amount` | unchanged column (migration 1724620000000); R3 now stores a partial amount in it. |

`deploy/initdb` is NOT updated by this job: it needs the two tables, the two trigger functions/triggers and the 3 indexes above.

### 3.16 C1 (additive, migrations 1724780000000, 1724790000000)

| Object | Notes |
|---|---|
| `order_paid_at_history` | (id, order_id, changed_by, changed_at, old_paid_at, new_paid_at, reason). Append-only: row trigger rejects UPDATE/DELETE, statement trigger rejects TRUNCATE (migration 1724780000000). |
| `orders.sales_eligible_before_refund_at` | timestamptz NULL: copy of `sales_eligible_at` taken when a full refund clears it; finds the TEAM month / GLOBAL quarter of the order afterwards (migration 1724790000000). |
| `commission_base_orders` | (run_id, order_id, period_kind MONTH/QUARTER, period_key, subtotal_cents, taken_at), PK (run_id, order_id), index on order_id: the order set one run of the monthly TEAM / quarterly GLOBAL base read counted; ledger rows of that run carry `meta.baseRunId` (migration 1724790000000). |
| `orders.commission_refund_attempt_at` | timestamptz NULL: last sweep attempt (NULL = never / re-queued); the sweep orders by it, NULLS FIRST, so parked orders rotate. |
| `orders.commission_refund_applied_cents` | bigint NOT NULL DEFAULT 0: refunded cents whose commission reversal is fully applied; the hourly sweep selects orders where refunded cents are above it. |
| `commission_ledger.meta.refund` | `{ grossTwdCents, credited, racTotal, byOrder: { <orderId>: { applied, reducedTwd, rac, debitedPts } } }` per row; reverse rows (`REVERSE:<key>` for a 100% step, `REVERSE:S:<sha1>` otherwise) are VOID audit rows with the debit tx. |
| `system_settings` | values may now be boolean / decimal (jsonb already); keys `taxEnabled`, `taxRatePercent`, `maxSlotsPerAccount` default 100. No schema change. |
