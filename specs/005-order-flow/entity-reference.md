# 005 — Order Flow: Entity Field Reference

> Module nghiệp vụ: đặt hàng, vận chuyển, hủy, RMA.  
> Branch implement: `feat/006-order-flow` (số nhánh git ≠ số folder specs).  
> Quyết định MVP đã chốt: payment/shipping **stub**; RMA approve → `REFUND_APPROVED` **không** gọi payment gateway; không cart BE.

---

## Variant — bổ sung cho checkout (từ 004)

**Bảng DB:** `inventory_variants` (đã có)


| Field                   | Type          | Tác dụng                                                                       |
| ----------------------- | ------------- | ------------------------------------------------------------------------------ |
| `availableStock`        | int           | Tồn bán được — giảm khi đặt hàng (reserve) hoặc khi approve phiếu `ADJUST_OUT` |
| `reservedStock` *(mới)* | int default 0 | Đã giữ cho đơn chưa giao xong — **không** bán tiếp trên listing                |


**Quy tắc stock (order):**

```
Checkout (đủ hàng):
  availableStock -= qty
  reservedStock  += qty

Cancel / auto-expire PENDING > 30d:
  reservedStock  -= qty
  availableStock += qty

DELIVERED:
  reservedStock  -= qty
  (available không tăng lại — hàng đã xuất)

RMA restock: Seller tạo phiếu IN/ADJUST_IN (004) — order module không tự cộng stock
```

> Public listing `stock` = `SUM(availableStock)` — **không** cộng `reservedStock`.  
> Reserve/release **không** ghi `stock_ledger` (ledger vẫn chỉ từ phiếu 004).

---



## Order — Đơn hàng

**Bảng DB:** `orders`


| Field                     | Type                  | Tác dụng                                            |
| ------------------------- | --------------------- | --------------------------------------------------- |
| `id`                      | UUID PK               | Định danh đơn                                       |
| `code`                    | varchar(32)           | Mã hiển thị (auto `ORD-YYYYMMDD-XXXX`), unique      |
| `buyerId`                 | UUID FK → users       | Người mua                                           |
| `shopId`                  | UUID FK → shops       | **Một đơn = một shop** (checkout reject multi-shop) |
| `status`                  | varchar(32)           | Xem enum bên dưới                                   |
| `subtotal`                | numeric               | Tổng tiền hàng (sum line)                           |
| `shippingFee`             | numeric               | Phí ship từ **ShippingQuote stub**                  |
| `total`                   | numeric               | `subtotal + shippingFee`                            |
| `currency`                | varchar(3)            | **Mặc định `USD`** (khớp `sellingPrice` seed / listing) |
| `paymentMethod`           | varchar(20)           | `COD` \| `MOCK` (stub)                                  |
| `shippingAddress`         | json                  | Địa chỉ giao (snapshot lúc đặt)                     |
| `cancelReason`            | varchar(500) nullable | Lý do hủy                                           |
| `paidAt`                  | timestamptz nullable  | Khi chuyển `PAID`                                   |
| `deliveredAt`             | timestamptz nullable  | Khi `DELIVERED` — mốc tính 7 ngày RMA               |
| `createdAt` / `updatedAt` | timestamptz           |                                                     |


**Index:** `(buyerId, createdAt)`, `(shopId, status)`, `(code)` UNIQUE

### Order status

```
PENDING ──pay/mock──► PAID ──► CONFIRMED ──► PACKED ──► SHIPPED ──► DELIVERED
   │         │            │          │
   └─────────┴────────────┴──────────┴── cancel (trước SHIPPED) ──► CANCELLED

DELIVERED ──RMA approve──► REFUND_APPROVED
REFUND_APPROVED ──(sau / manual / 007)──► REFUNDED   # MVP có thể chưa expose mark-refunded
```


| Status            | Ý nghĩa                                          |
| ----------------- | ------------------------------------------------ |
| `PENDING`         | Chờ thanh toán (COD / chưa mock-paid)            |
| `PAID`            | Đã thanh toán (stub MOCK)                        |
| `CONFIRMED`       | Shop xác nhận                                    |
| `PACKED`          | Đã đóng gói                                      |
| `SHIPPED`         | Đang giao                                        |
| `DELIVERED`       | Giao xong — trừ dứt `reservedStock` + settlement |
| `CANCELLED`       | Đã hủy — hoàn reserved → available               |
| `REFUND_APPROVED` | RMA duyệt — KT hoàn tiền **ngoài** hệ thống      |
| `REFUNDED`        | Đã hoàn (reserved cho phase sau / 007)           |


**Cancel được phép khi:** `PENDING`  `PAID`  `CONFIRMED`  `PACKED` (chưa `SHIPPED` / `DELIVERED`).

---



## OrderItem — Dòng hàng

**Bảng DB:** `order_items`


| Field           | Type                         | Tác dụng                       |
| --------------- | ---------------------------- | ------------------------------ |
| `id`            | UUID PK                      |                                |
| `orderId`       | UUID FK → orders             |                                |
| `variantId`     | UUID FK → inventory_variants | SKU tại lúc đặt                |
| `productId`     | UUID FK → products           | Snapshot quan hệ               |
| `sku`           | varchar(64)                  | Snapshot                       |
| `titleSnapshot` | varchar(200)                 | Tên SP lúc đặt                 |
| `unitPrice`     | numeric                      | `variant.sellingPrice` lúc đặt |
| `quantity`      | int ≥ 1                      |                                |
| `lineTotal`     | numeric                      | `unitPrice * quantity`         |


---



## OrderStatusHistory — Lịch sử chuyển trạng thái

**Bảng DB:** `order_status_history`


| Field        | Type                  | Tác dụng                               |
| ------------ | --------------------- | -------------------------------------- |
| `id`         | UUID PK               |                                        |
| `orderId`    | UUID FK               |                                        |
| `fromStatus` | varchar nullable      | `null` khi tạo đơn                     |
| `toStatus`   | varchar               |                                        |
| `actorId`    | UUID nullable         | User thao tác / `null` nếu system cron |
| `note`       | varchar(500) nullable |                                        |
| `createdAt`  | timestamptz           |                                        |


---



## RmaRequest — Đổi trả / hoàn tiền

**Bảng DB:** `rma_requests`


| Field                     | Type                  | Tác dụng                                                     |
| ------------------------- | --------------------- | ------------------------------------------------------------ |
| `id`                      | UUID PK               |                                                              |
| `orderId`                 | UUID FK → orders      | Một đơn có thể 1 RMA active (MVP: max 1 non-rejected)        |
| `buyerId`                 | UUID                  |                                                              |
| `shopId`                  | UUID                  |                                                              |
| `status`                  | varchar               | `PENDING` | `APPROVED` | `REJECTED` | `CLOSED`               |
| `reason`                  | text                  | Lý do buyer (bắt buộc) |
| `evidenceUrls`            | json default `[]`     | URL ảnh bằng chứng — **optional**; upload multipart giống product (max **5**) |
| `bankInfo`                | json                  | `{ bankName, accountNumber, accountName }` — KT chuyển ngoài |
| `reviewerId`              | UUID nullable         | Admin / ACCOUNTANT                                           |
| `reviewNote`              | varchar(500) nullable |                                                              |
| `decidedAt`               | timestamptz nullable  |                                                              |
| `createdAt` / `updatedAt` | timestamptz           |                                                              |


**Tạo RMA chỉ khi:** order `DELIVERED` và `now - deliveredAt ≤ 7 days`.

**Evidence ảnh (optional, giống product gallery):**

1. `POST /orders/:orderId/rma` — body JSON: `reason` + `bankInfo` (không bắt buộc ảnh) → RMA `PENDING`, `evidenceUrls = []`
2. `POST /rma/:rmaId/evidence` — `multipart/form-data` field `images`, max **5** file, WebP → MinIO (reuse `@ProductImageUpload` / `MultipartFilesUpload` pattern, limit 5)
3. `DELETE /rma/:rmaId/evidence` — body `{ urls: string[] }` (optional, chỉ khi RMA còn `PENDING`)

Upload chỉ cho **buyer chủ RMA** và chỉ khi `status = PENDING`.

**Approve (MVP):**

- RMA → `APPROVED`
- Order → `REFUND_APPROVED`
- **Không** gọi payment gateway
- Notify / báo cáo cho KT

**Reject:** RMA → `REJECTED`.

**Restock:** Seller dùng phiếu kho 004 (`IN` / `ADJUST_IN`) — ghi chú hàng trả.

---

## SellerSettlement — Doanh thu chờ đối soát

**Bảng DB:** `seller_settlements`

| Field | Type | Tác dụng |
|-------|------|----------|
| `id` | UUID PK | |
| `shopId` | UUID | Shop được ghi nhận doanh thu |
| `orderId` | UUID UNIQUE | Một dòng / đơn khi `DELIVERED` |
| `amount` | numeric | MVP = `order.subtotal` (tiền hàng, chưa trừ phí sàn / ship) |
| `currency` | varchar(3) | Copy từ order — **`USD`** |
| `status` | varchar | `PENDING_RECONCILE` (mở rộng ở 007: đã chi trả / đã khóa…) |
| `createdAt` | timestamptz | |

### Để làm gì?

Khi đơn **giao thành công** (`DELIVERED`), sàn cần nhớ: *shop này được bao nhiêu tiền từ đơn này*, để sau kế toán / finance (module 007) **đối soát và chi trả (payout)** cho seller.

- **Không** cộng tiền vào ví seller ngay lúc `DELIVERED` (MVP không auto-transfer).
- Settlement = **bút toán chờ**: “đơn X của shop Y = amount Z USD — chưa chi”.
- Admin/KT xem danh sách `PENDING_RECONCILE` để biết phải trả seller bao nhiêu.
- Khi có RMA `REFUND_APPROVED`, phase sau có thể điều chỉnh / đánh dấu settlement (007) — MVP chỉ tạo lúc `DELIVERED`.

Tạo trong cùng TX khi chuyển order → `DELIVERED`.

---

## Checkout rules (bổ sung)

- Tất cả `variantId` phải cùng **một** `shopId`.
- **Seller không được mua hàng của shop mình:** nếu `shops.owner_id === buyerId` **hoặc** `users.shopId === order.shopId` → `403` / `ORDER_OWN_SHOP_FORBIDDEN`.
- User vừa là BUYER vừa SELLER vẫn mua được **shop khác**.

---

## Quan hệ

```
users (buyer)
  └── orders
        ├── order_items → inventory_variants
        ├── order_status_history
        ├── rma_requests
        └── seller_settlements (khi DELIVERED)

shops
  └── orders (shopId)
```

---

## Stubs

### ShippingQuoteService

- Input: shopId, address, items (weight optional)
- Output: `{ fee: number }` — MVP flat fee **USD** (vd. `5.00`)
- Thay GHN/GHTK sau, giữ cùng interface

### OrderPaymentService (stub)

- `COD` → order `PENDING`
- `MOCK` → order `PAID` + `paidAt`
- Không gọi cổng thật (007)

---

## Background job

- Cron (Nest Schedule): mỗi ngày quét `status = PENDING` và `createdAt < now - 30 days`
- Auto `CANCELLED` + hoàn `reserved → available` (giống flow cancel)

---

## Permissions (RBAC)

| Permission | BUYER | SELLER | WAREHOUSE | CS | ACCOUNTANT | ADMIN |
|------------|-------|--------|-----------|----|------------|-------|
| `CREATE_ORDER` | SELF | —* | — | — | — | ALL |
| `VIEW_ORDER` | SELF | SHOP | ALL | ALL | ALL | ALL |
| `UPDATE_ORDER` | — | SHOP | ALL | ALL | — | ALL |
| `CANCEL_ORDER` | SELF | SHOP | — | APPROVE | — | ALL |
| `PROCESS_RMA` | SELF (create) | SHOP | ALL | ALL | APPROVE | ALL |

\* Seller **không** checkout shop của chính mình. Muốn mua shop khác: cần role `BUYER` (hoặc tài khoản buyer riêng). Admin `CREATE_ORDER` **ALL**: `POST /admin/orders/checkout` với `buyerId` — tạo đơn hộ khách (own-shop check theo buyer đích).