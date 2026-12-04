# API Reference — MQ Backend

## 1. Tổng quan

- **Base URL**: `http://localhost:3000/api/v1`
- **Authentication**: Cookie-based JWT (httpOnly)
- **Content-Type**: `application/json`
- **Response Envelope**: `{ statusCode, data, meta?, message? }`
- **Swagger UI**: `http://localhost:3000/docs`

---

## 2. Response Format

### Success Response

```json
{
  "statusCode": 200,
  "data": { ... },
  "meta": {
    "page": 1,
    "pageSize": 20,
    "total": 100,
    "totalPages": 5
  }
}
```

### Error Response

```json
{
  "statusCode": 400,
  "error": "BAD_REQUEST",
  "message": "Validation failed",
  "data": {
    "code": "VALIDATION_ERROR",
    "details": [...]
  }
}
```

---

## 3. Authentication — `/auth`

| Method | Endpoint | Mô tả | Auth | Rate Limit |
|--------|----------|--------|------|-----------|
| POST | `/auth/register` | Bắt đầu đăng ký — gửi OTP | No | 5/60s |
| POST | `/auth/register/verify-otp` | Xác nhận OTP hoàn tất đăng ký | No | — |
| POST | `/auth/register/resend-otp` | Gửi lại OTP đăng ký | No | 3/60s |
| POST | `/auth/login` | Đăng nhập — set cookie | No | — |
| POST | `/auth/refresh` | Refresh token từ cookie | Cookie | — |
| POST | `/auth/logout` | Đăng xuất — clear cookie | JWT | — |
| POST | `/auth/forgot-password/request-otp` | Yêu cầu OTP reset password | No | 5/60s |
| POST | `/auth/forgot-password/reset` | Verify OTP + set password mới | No | — |

### Ví dụ: Register

**Request:**
```json
POST /api/v1/auth/register
{
  "email": "user@example.com",
  "fullName": "Nguyen Van A",
  "referrerCode": "ABC12345"
}
```

**Verify OTP Request (`POST /api/v1/auth/register/verify-otp`):**
```json
POST /api/v1/auth/register/verify-otp
{
  "email": "user@example.com",
  "otp": "123456",
  "password": "SecureP@ss123"
}
```

**Response (200):**
```json
{
  "statusCode": 200,
  "data": {
    "message": "OTP sent to email"
  }
}
```

### Ví dụ: Login

**Request:**
```json
POST /api/v1/auth/login
{
  "email": "user@example.com",
  "password": "SecureP@ss123"
}
```

**Response (200):**
```json
{
  "statusCode": 200,
  "data": {
    "id": "uuid",
    "email": "user@example.com",
    "fullName": "Nguyen Van A",
    "roles": ["BUYER"],
    "mlmRank": 0
  }
}
```
*Cookies `access_token` và `refresh_token` được set httpOnly.*

---

## 4. Users — `/users`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/users/me` | Lấy profile hiện tại | VIEW_PROFILE |
| PATCH | `/users/me` | Cập nhật profile | EDIT_PROFILE |
| POST | `/users/me/avatar` | Upload avatar | EDIT_PROFILE |
| DELETE | `/users/me/avatar` | Xóa avatar | EDIT_PROFILE |
| PATCH | `/users/me/password` | Đổi password | EDIT_PROFILE |
| POST | `/users/me/wallet-pin` | Set/change wallet PIN | SET_WALLET_PIN |

### Admin Users — `/admin/users`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/users` | Danh sách users (paginated) | VIEW_USERS |
| GET | `/admin/users/:id` | Chi tiết user | VIEW_USERS |
| PATCH | `/admin/users/:id/status` | Lock/unlock user | DELETE_ACCOUNT |
| PATCH | `/admin/users/:id/roles` | Gán role | ASSIGN_ROLES |

### Staff — `/admin/staff`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/staff` | Danh sách staff | MANAGE_STAFF |
| POST | `/admin/staff` | Tạo staff account | MANAGE_STAFF |
| PATCH | `/admin/staff/:id` | Cập nhật staff | MANAGE_STAFF |
| DELETE | `/admin/staff/:id` | Khóa staff | MANAGE_STAFF |

---

## 5. Shops — `/shops`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| POST | `/shops` | Tạo shop (upgrade to seller) | UPGRADE_SELLER |
| GET | `/shops/me` | Shop của mình | EDIT_SHOP |
| PATCH | `/shops/me` | Cập nhật shop info | EDIT_SHOP |
| POST | `/shops/me/logo` | Upload logo | EDIT_SHOP |
| POST | `/shops/me/banner` | Upload banner | EDIT_SHOP |
| GET | `/shops/storefront/:slug` | Public storefront | — (public) |

### Admin Shops — `/admin/shops`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/shops` | Danh sách shops | APPROVE_SELLER |
| PATCH | `/admin/shops/:id/approve` | Duyệt shop | APPROVE_SELLER |
| PATCH | `/admin/shops/:id/reject` | Từ chối shop | APPROVE_SELLER |
| PATCH | `/admin/shops/:id/suspend` | Đình chỉ shop | SUSPEND_SHOP |

---

## 6. Products — `/products`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/products` | Catalog public (filter, search, paginate) | VIEW_PROD_PUB |
| GET | `/products/:id` | Chi tiết sản phẩm | VIEW_PROD_PUB |
| POST | `/products` | Tạo sản phẩm (seller) | CREATE_PRODUCT |
| PATCH | `/products/:id` | Cập nhật sản phẩm | EDIT_PRODUCT |
| DELETE | `/products/:id` | Xóa sản phẩm | DELETE_PRODUCT |
| POST | `/products/:id/images` | Upload gallery images | EDIT_PRODUCT |

### Admin Products

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/products` | Tất cả products (backend view) | VIEW_PROD_BKG |
| PATCH | `/admin/products/:id/approve` | Duyệt product | APPROVE_PRODUCT |
| PATCH | `/admin/products/:id/reject` | Từ chối product | APPROVE_PRODUCT |

---

## 7. Inventory — `/inventory`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/inventory/warehouses` | Danh sách kho của shop | VIEW_INVENTORY |
| POST | `/inventory/warehouses` | Tạo kho | ADD_INVENTORY |
| GET | `/inventory/stock` | Tồn kho (by warehouse/variant) | VIEW_INVENTORY |
| POST | `/inventory/slips` | Tạo phiếu nhập/xuất | ADD_INVENTORY |
| GET | `/inventory/slips` | Danh sách phiếu | VIEW_INVENTORY |
| POST | `/inventory/transfers` | Chuyển kho | SYNC_INVENTORY |
| GET | `/inventory/ledger` | Stock ledger (audit trail) | VIEW_INVENTORY |

---

## 8. Orders — `/orders`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| POST | `/orders/shipping-quote` | Tính phí ship (preview) | CREATE_ORDER |
| POST | `/orders/checkout` | Đặt hàng (idempotent) | CREATE_ORDER |
| GET | `/orders` | Danh sách đơn (buyer/seller view) | VIEW_ORDER |
| GET | `/orders/:id` | Chi tiết đơn hàng | VIEW_ORDER |
| PATCH | `/orders/:id/status` | Cập nhật trạng thái (seller flow) | UPDATE_ORDER |
| POST | `/orders/:id/cancel` | Hủy đơn | CANCEL_ORDER |
| POST | `/orders/:id/rma` | Tạo yêu cầu trả hàng | PROCESS_RMA |

### Checkout Request

```json
POST /api/v1/orders/checkout
Headers: { "Idempotency-Key": "uuid-v4" }
{
  "items": [
    { "variantId": "uuid", "quantity": 2 }
  ],
  "shippingAddress": {
    "fullName": "Nguyen Van A",
    "phone": "0912345678",
    "address": "123 Nguyen Hue, Q1, HCM",
    "city": "Ho Chi Minh",
    "district": "Quan 1",
    "ward": "Phuong Ben Nghe"
  },
  "paymentMethod": "COD",
  "note": "Giao buổi sáng"
}
```

---

## 9. Wallet — `/wallet`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/wallet` | Xem ví (balance, frozen) | VIEW_WALLET |
| GET | `/wallet/transactions` | Lịch sử giao dịch | VIEW_WALLET |
| POST | `/wallet/transfer` | Chuyển P2P | TRANSFER_P2P |
| POST | `/wallet/payout` | Yêu cầu rút tiền | CREATE_PAYOUT |

### Admin Wallet

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/wallet/payouts` | Danh sách yêu cầu rút | APPROVE_PAYOUT |
| PATCH | `/admin/wallet/payouts/:id/approve` | Duyệt rút tiền | APPROVE_PAYOUT |
| PATCH | `/admin/wallet/payouts/:id/reject` | Từ chối | APPROVE_PAYOUT |
| POST | `/admin/wallet/payouts/:id/process` | Xử lý chuyển khoản | PROCESS_PAYOUT |
| POST | `/admin/wallet/payouts/:id/resolve` | Đóng payout PROCESSING/PAID_UNRECONCILED (`{outcome: COMPLETED\|FAILED, gatewayRef?, note}`), SUPER_ADMIN | PROCESS_PAYOUT |
| GET | `/admin/orders/refund-obligations`, `/admin/orders/refund-obligations/:id` | Nghĩa vụ hoàn tiền (chỉ đọc) | APPROVE_PAYOUT |
| GET | `/admin/wash-trading-flags` | Cờ nghi wash-trading (chỉ để xem xét) | VIEW_AUDIT_LOG |
| POST | `/admin/wallet/adjust` | Điều chỉnh số dư thủ công | ADJUST_POINTS |

---

## 10. MLM — `/mlm`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/mlm/referral-link` | Lấy link giới thiệu | GET_REF_LINK |
| GET | `/mlm/network` | Cây downline (tree view) | VIEW_MLM_TREE |
| GET | `/mlm/commissions` | Lịch sử hoa hồng | VIEW_MLM_COMSN |
| GET | `/mlm/leaderboard` | Bảng xếp hạng | VIEW_LEADERBD |

### Admin MLM

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/mlm/rank-configs` | Cấu hình cấp bậc | CONFIG_MLM |
| PUT | `/admin/mlm/rank-configs` | Cập nhật cấu hình rank | CONFIG_MLM |
| GET | `/admin/mlm/promotion-rules` | Quy tắc thăng hạng | CONFIG_MLM |

---

## 11. Finance — `/finance`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/finance/config` | Xem cấu hình phí sàn | CONFIG_FEE |
| PATCH | `/admin/finance/config` | Cập nhật phí | CONFIG_FEE |
| GET | `/admin/finance/payouts` | Danh sách seller payout | PAYOUT_SELLER |
| POST | `/admin/finance/payouts/generate` | Tạo đợt payout | PAYOUT_SELLER |

---

## 12. Marketing — `/marketing`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/marketing/banners` | Danh sách banner (public) | — |
| GET | `/marketing/promotions` | Active promotions | — |
| POST | `/admin/marketing/banners` | Tạo banner | MANAGE_CONTENT |
| POST | `/admin/marketing/promotions` | Tạo promotion | MANAGE_PROMO |
| PATCH | `/admin/marketing/promotions/:id` | Sửa promotion | MANAGE_PROMO |

---

## 13. Reviews — `/reviews`

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/products/:id/reviews` | Xem reviews sản phẩm | VIEW_REVIEW |
| POST | `/products/:id/reviews` | Viết review | CREATE_REVIEW |
| POST | `/reviews/:id/reply` | Shop reply review | REPLY_REVIEW |
| PATCH | `/admin/reviews/:id/moderate` | Ẩn/hiện review | MODERATE_REVIEW |

---

## 14. Notifications — `/notifications`

Target model: content (`notifications`) + audience (`notification_targets`) + per-user receipt (`notification_users`). Inbox = `ALL` OR `ROLE` ∈ user.roles OR `USER` = userId OR `SHOP_ROLE` + same `shopId`. Unread = match and `read_at` IS NULL (missing receipt counts as unread).

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/notifications` | Inbox (paginated; `category`, `unreadOnly`) | (authenticated) |
| POST | `/notifications/:id/read` | Đánh dấu đã đọc | (authenticated) |
| POST | `/notifications/read-all` | Đọc tất cả đang hiện | (authenticated) |
| DELETE | `/notifications/:id` | Ẩn khỏi inbox của mình | (authenticated) |
| GET | `/notifications/stream` | SSE (không replay) | (authenticated) |
| GET | `/admin/notifications/catalog` | Catalog type × role (read-only) | SEND_NOTIFICATION |
| GET | `/admin/notifications/recipient-count` | Ước lượng người nhận | SEND_NOTIFICATION |
| GET | `/admin/notifications` | Lịch sử Admin đã gửi | SEND_NOTIFICATION |
| POST | `/admin/notifications` | Soạn tay (broadcast types only) | SEND_NOTIFICATION |

---

## 15. Audit & System

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/audit-logs` | Xem audit logs | VIEW_AUDIT_LOG |
| POST | `/admin/backups` | Tạo backup | BACKUP_RESTORE |
| GET | `/admin/backups` | Danh sách backup | BACKUP_RESTORE |
| POST | `/admin/backups/:id/restore` | Restore backup | BACKUP_RESTORE |

---

## 16. Health Check

| Method | Endpoint | Mô tả | Auth |
|--------|----------|--------|------|
| GET | `/health` | Kiểm tra hệ thống sống | No |

---

## 17. Idempotency

Các endpoint có decorator `@Idempotent()` yêu cầu header:

```
Idempotency-Key: <uuid-v4>
```

- Cùng key + cùng body → trả lại response đã cache (trong 24h)
- Khác body với cùng key → trả 409 Conflict
- Áp dụng cho: `POST /orders/checkout`, các thao tác tài chính

---

## 18. Pagination

Query params chuẩn cho list endpoints:

| Param | Type | Default | Mô tả |
|-------|------|---------|--------|
| `page` | number | 1 | Trang hiện tại |
| `pageSize` | number | 20 | Số item/trang (max 100) |

Response meta:

```json
{
  "meta": {
    "page": 1,
    "pageSize": 20,
    "total": 150,
    "totalPages": 8
  }
}
```

---

## 19. Error Codes

| Code | HTTP | Mô tả |
|------|------|--------|
| `VALIDATION_ERROR` | 400 | Input không hợp lệ |
| `UNAUTHORIZED` | 401 | Chưa đăng nhập hoặc token hết hạn |
| `FORBIDDEN` | 403 | Không có quyền |
| `NOT_FOUND` | 404 | Resource không tồn tại |
| `CONFLICT` | 409 | Duplicate hoặc idempotency conflict |
| `INSUFFICIENT_STOCK` | 400 | Không đủ tồn kho |
| `ORDER_NOT_CANCELLABLE` | 400 | Đơn không thể hủy (đã ship) |
| `INVALID_STATUS_TRANSITION` | 400 | Chuyển trạng thái không hợp lệ |
| `INSUFFICIENT_BALANCE` | 400 | Không đủ số dư ví |
| `WALLET_PIN_REQUIRED` | 400 | Cần nhập PIN ví |
| `RMA_EXPIRED` | 400 | Quá hạn trả hàng (>7 ngày) |
| `RATE_LIMIT_EXCEEDED` | 429 | Quá nhiều request |
| `NOTIFICATION_NOT_FOUND` | 404 | Notification không thuộc inbox user |
| `NOTIFICATION_BROADCAST_FORBIDDEN` | 400 | Admin gửi type `system` (catalog khóa) |
| `NOTIFICATION_INVALID_TARGETS` | 400 | Targets rỗng / không hợp lệ |
| `INTERNAL_ERROR` | 500 | Lỗi hệ thống |

---

## 20. CR 11/11 phase A additions

### Settings — `/admin/settings` (R2a)

| Method | Endpoint | Mô tả | Permission |
|--------|----------|--------|-----------|
| GET | `/admin/settings` | List all settings | CONFIG_SYS (ADMIN, SUPER_ADMIN) |
| GET | `/admin/settings/:key/history?limit=` | Append-only change history, newest first (limit 1..200, default 50) | CONFIG_SYS |
| PUT | `/admin/settings/:key` | Change one setting | CONFIG_SYS, SUPER_ADMIN only |

`GET /admin/settings` -> `{ message, data: { items: [{ key, value, default, isDefault, min, max, nullable, description, nullMeaning, updatedBy, updatedAt }] } }` where `key` is one of `dividendEditWindowDays`, `proofStaleAutoCancelDays`, `maxSlotsPerAccount` (default 100), `maxTotalSlots`, `taxEnabled` (C1-8, boolean, default false), `taxRatePercent` (C1-8, decimal 0..100 with at most 2 decimals, default 0); `kind` is `int | bool | decimal` and `min`/`max` are null for a bool; `value` is an integer, boolean or decimal depending on `kind`, or null where `nullable`.
`PUT /admin/settings/:key` body `{ "value": 15 | true | 5.25 | null, "reason": "3..500 chars" }` -> 200 `{ message: 'Setting updated' | 'Setting unchanged', data: { ...item, changed } }`. 400 `SETTING_INVALID` (not an integer, outside min/max, null where not allowed), 404 `SETTING_NOT_FOUND` (unknown key), 400 validation (reason missing/short, extra fields), 403 for other roles. History item: `{ id, key, oldValue, newValue, changedBy, reason, at }`.

### Order views (R4, R7)

Every order view (`/orders*`, `/admin/orders*`) gains `payableAmount: number`, `payableCurrency: string`, `fxRateLocked: number | null` (see business-rules CR-R4). `total`/`currency` remain the internal TWD amounts; show `payableAmount payableCurrency` to the buyer. `paymentProofRetention` for a bill: `status` `live` with `deleteAt: null` while the order is not completed; after completion `deleteAt` = first deletion day (Taipei midnight, ISO), `status: 'notice'` from 30 days before.

### Removed (R1)

MQ-08: `GET /admin/mlm/commissions/loyalty-history/:userId` (adds `enabled`, `countingFromMonth`); `GET /admin/mlm/commissions/report` has a `loyalty` block only while `loyaltyBonusEnabled` is on or the period has such bonuses; `GET /admin/mlm/commissions/monthly-overview` rows carry `credited.loyaltyCount`, `credited.loyaltyPayoutTotal`, `pending.loyaltyCount`, `pending.loyaltyPayoutTotal`. `GET /mlm/commissions` returns `loyaltyBonusEnabled`.

### Backups (R6)

`GET /admin/backups` rows gain `scheduled: boolean` and `prunedAt: string | null`; scheduled rows have `createdBy = 00000000-0000-0000-0000-000000000000` (show as "system"). A pruned row has `storageKey: null` and cannot be downloaded.

New error codes: `SETTING_INVALID` (400), `SETTING_NOT_FOUND` (404). New notification type: `ORDER_STALE_BILL_REMINDER` (seller). MQ-08 restored `COMMISSION_LOYALTY_CREDITED`.

### Dividend (加盟主分紅) — `/admin/dividend` (R2b-e, R8)

Reads need `VIEW_MLM_COMSN` (ACCOUNTANT, ADMIN, SUPER_ADMIN). Writes need `CONFIG_MLM` without approval marker (SUPER_ADMIN only), an `Idempotency-Key` header and a `reason` (3..500). BUYER/SELLER/WAREHOUSE/CS get 403. Nothing here writes to wallet, ledger or orders.

| Method | Endpoint | Mô tả |
|--------|----------|-------|
| GET | `/admin/dividend/rates` | `data: { today, default:{rateBps,ratePercent}, current:{rateBps,ratePercent,rateId}, items:[{id,rateBps,ratePercent,effectiveDate,reason,createdBy,createdAt,status:'effective'|'upcoming'|'superseded',current}] }` |
| POST | `/admin/dividend/rates` | body `{ratePercent:0..100 (2 decimals), effectiveDate:'YYYY-MM-DD' (today or later, GMT+8), reason}` -> 201 the new item. 400 `DIVIDEND_INPUT_INVALID` (past/invalid date, bad percent), 409 `DIVIDEND_RATE_CONFLICT` (that date already applies) |
| GET | `/admin/dividend/slots?quarter=2026Q4` | `data: { quarter, locked, lockAt, editWindowDays, caps:{maxSlotsPerAccount,maxTotalSlots}, totalSlots, items:[{userId,email,fullName,slots,expiresAt,sinceQuarter}] }` (default current quarter) |
| GET | `/admin/dividend/slots/history?userId=&limit=` | append-only log newest first: `{id,userId,quarter,slots,expiresAt,kind,transferId,counterpartyUserId,reason,createdBy,createdAt}` |
| POST | `/admin/dividend/slots` | body `{userId, slots (absolute, >= 0), quarter? ('2026Q4', default current, not future), expiresAt? (ISO), reason}` -> 201 the new version. 409 `DIVIDEND_QUARTER_LOCKED` (details `{quarter,lockedAt}`), 409 `DIVIDEND_SLOT_CAP_EXCEEDED` (details `{violations,caps}`), 404 `DIVIDEND_USER_NOT_FOUND`, 400 `DIVIDEND_INPUT_INVALID` (also "no change") |
| POST | `/admin/dividend/slots/transfer` | body `{fromUserId,toUserId,slots>=1,quarter?,reason}` -> 201 `{transferId, legs:[out,in]}`. 409 `DIVIDEND_SLOT_INSUFFICIENT` (not enough / expiring source), plus the lock/cap/user errors above |
| GET | `/admin/dividend/quarters/:quarter/report` | READ-ONLY preview/report, see below |

Report `data`: `{ quarter, range:{start,end,firstDay,lastDay}, closed, locked, lockAt, editWindowDays, currentQuarter, rewardDateSource:'orders.sales_eligible_at', byRateInterval:[{from,to,rateBps,ratePercent,rateId,isDefaultRate,orderCount,salesBaseCents,poolCents}], totals:{orderCount,salesBaseCents,salesBase,rawPoolCents,poolCents,pool,totalSlots,distributedNtd}, byAccount:[{userId,email,fullName,slots,shareNtd}], remainder:{label:'khoản thu từ tính toán chênh lệch',cents,amount}, excluded:{pendingRefundOrders}, refundsAfterLock:{refundCents,refund,orderCount,appliedToPool:false} }`. `refundsAfterLock` lists partial refunds completed after the quarter locked; they are NOT subtracted from the pool of a locked quarter. Money is integer cents (`...Cents`) or a 2-decimal string; shares are whole NTD. `closed=false` means a projection of the running quarter. `poolCents` is 0 when `totalSlots` is 0 (`rawPoolCents` shows what the sales would give).

### RMA approve with a partial refund (R3)

`POST /rma/:rmaId/approve` (seller) and `POST /admin/rma/:rmaId/approve` (staff) share the body schema `ApproveRmaDto { note?, refundAmount? }` (C1-3: the seller may send `refundAmount` for the seller's own shop; on the admin route only ADMIN / SUPER_ADMIN may, CS / WAREHOUSE get 400 `RMA_REFUND_AMOUNT_INVALID`). `refundAmount` is a string or number, > 0, at most 2 decimals, at most what is left of the order total. Omitted = the whole remaining amount. `rma.refundAmount` / `refundCurrency` (TWD) show it. A partial refund keeps the order DELIVERED after completion; commissions of every type are reduced in proportion (CR-C1-1). 400 `RMA_REFUND_AMOUNT_INVALID` (details `{orderTotal, alreadyRefunded, requested}`). A seller is still limited to RMAs of their own shop.


### Order payment date (C1-9)

| Method | Path | Purpose | Permission |
|---|---|---|---|
| PATCH | `/admin/orders/:orderId/paid-at` | Change `orders.paid_at` (header `Idempotency-Key` required) | CONFIG_SYS, SUPER_ADMIN only |
| GET | `/admin/orders/:orderId/paid-at-history` | Edit history, newest first | CONFIG_SYS (ADMIN, SUPER_ADMIN) |

`PATCH` body `{ "paidAt": "2026-11-10T09:30:00+08:00" (explicit offset required), "reason": "3..500 chars" }` -> 200 `{ message, data: { orderId, oldPaidAt, newPaidAt, changed, touchesSalesEligibility: false } }`. 400 `ORDER_PAID_AT_INVALID` (not paid yet, future date, before the order was created, bad date), 409 `DIVIDEND_QUARTER_LOCKED` (details `{ quarter, lockedAt }`), 404 `ORDER_NOT_FOUND`. Only `paid_at` changes (not `sales_eligible_at`, commissions or wallets). History item: `{ id, orderId, changedBy, changedAt, oldPaidAt, newPaidAt, reason }`.
Dividend report: `tax { applied, rateBps, ratePercent }` and `totals.salesBaseBeforeTaxCents`, `totals.taxExcludedCents` were added (C1-8).


### Refund cases (C2)

Money moves OUTSIDE the system: the seller transfers the refund and the case records who said what. Amounts are decimal strings (TWD, 2 dp) built from integer cents; `display` is the amount at the order's locked fx (null when the order has no snapshot).

Buyer / seller (outside `/admin`, permission RESPOND_REFUND_CASE = BUYER self, SELLER shop; the service then requires being the buyer / the shop owner, anyone else gets 404):

| Method | Path | Purpose |
|---|---|---|
| GET | `/refund-cases/as-buyer?status&page&pageSize` | my refunds as a buyer |
| GET | `/refund-cases/as-seller?status&page&pageSize` | refunds my shops owe |
| GET | `/refund-cases/:id` | detail + event history (no actor ids for parties) |
| POST | `/refund-cases/:id/mark-paid` | seller: transferred. Body `{ note?, reference? }` |
| POST | `/refund-cases/:id/confirm` | buyer: received (closes). Body `{ note? }` |
| POST | `/refund-cases/:id/dispute` | buyer: not received. Body `{ note }` (3..1000 chars) |

All POSTs need `Idempotency-Key`; repeating an action that is already applied is a no-op (200, same body, no new event). Illegal moves: 409 `REFUND_CASE_INVALID_TRANSITION`; wrong party: 403; not a party or unknown id: 404 `REFUND_CASE_NOT_FOUND`; bad text: 400 `REFUND_CASE_INVALID`. For RMA cases mark-paid / confirm run through the RMA workflow (needs REFUND_PENDING with the refund proof uploaded / REFUND_SENT), so RMA errors can surface.

Staff (`/admin/refund-cases`, VIEW_REFUND_CASES = CS, ACCOUNTANT, ADMIN, SUPER_ADMIN; override OVERRIDE_REFUND_CASE = ADMIN, SUPER_ADMIN):

| Method | Path | Purpose |
|---|---|---|
| GET | `/admin/refund-cases` | list. Filters: `status` (comma list), `source` (CANCEL/RMA), `shopId`, `buyerId`, `orderCode`, `from`/`to` (Asia/Taipei dates, inclusive, on the opening time), `minAmount`/`maxAmount`, `overdue` (true/false), `kind` (partial/full) + `page`, `pageSize` (max 100), newest first |
| GET | `/admin/refund-cases/summary` | same filters: `counts {open, awaitingBuyer, disputed, buyerConfirmed, closed, total, overdue}`, `amounts[] {currency, total, open, awaitingBuyer, disputed, buyerConfirmed, closed, overdue}` |
| GET | `/admin/refund-cases/:id` | detail with events (actor id/name/email) and `rma {id, status, hasRefundProof}` |
| POST | `/admin/refund-cases/:id/override` | body `{ toStatus, reason }` (reason 3..1000): any status to any other; ADMIN_OVERRIDE event with `onBehalfOf`; `Idempotency-Key` required |

Case view: `{ id, orderId, orderCode, source, sourceId, shop{id,name}, buyer{id,name,email} (not in the buyer's own view), status, isPartial, amount, currency, display{amount,currency,fxRate}|null, sellerMarkedAt, sellerReference, buyerConfirmedAt, disputedAt, closedAt, createdAt, updatedAt, ageDays, overdue, actions[], hasRefundProof (seller and staff views; RMA cases: true once the seller uploaded the refund transfer proof, null for cancel cases; absent in the buyer view), selfDealing }`. `actions[]`: seller `MARK_PAID` (on an RMA case in status OPEN only once `hasRefundProof` is true: upload the proof on the RMA first), buyer `CONFIRM` / `DISPUTE`, staff `OVERRIDE` ONLY for ADMIN and SUPER_ADMIN (CS and ACCOUNTANT read the case with `actions: []`). A force action refused for lack of SLA escalation answers 409 `RMA_ESCALATION_REQUIRED` (the missing refund proof keeps `RMA_NOT_PENDING`). `overdue` needs setting `refundOverdueDays` (null = off). Event: `{ seq, at, kind, actorRole, onBehalfOf, from, to, amount, note, reference }` (+ `actorId, actorName, actorEmail` for staff).

### Accounting exports (C2-4)

`/admin/accounting-export/...`, permission EXPORT_ACCOUNTING (ACCOUNTANT, ADMIN, SUPER_ADMIN), CSV = UTF-8 with BOM, RFC 4180, CRLF, formula-injection safe, ISO 8601 with `+08:00` and a UTC column, amounts as decimal strings, ends with `TOTAL` lines, rate limited (10/min), audited (`admin.export.<kind>` + `.completed`), 422 `EXPORT_TOO_MANY_ROWS` above `ACCOUNTING_EXPORT_MAX_ROWS` (default 100000). Each has a `/summary` JSON twin.

| Path | Filters | Notes |
|---|---|---|
| `GET /refund-cases` (+`/summary`) | same as the tracking list | one row per case event; `amount_counted` carries the case amount on the first event only, so the column sums to the case total |
| `GET /commission-ledger` (+`/summary`) | `from`, `to` (required, Asia/Taipei days, max 366), `type`, `beneficiaryId` | `movement` CREDIT / REVERSAL / PENDING / VOID; CREDIT = gross, REVERSAL negative; wallet net = CREDIT + REVERSAL |
| `GET /wallet-transactions` (+`/summary`) | `from`, `to` (required), `reason`, `userId` | `amount_signed` in points (IN +, OUT -) |

### Country regions (C3a)

Regions: `TW`, `VN`, `MY`, `SG` (table `regions`; any case is accepted on input and stored upper case; `us` is not a region). An unknown or switched-off region is HTTP 400 `REGION_INVALID` (details `{ regionCode }`). There is no catalog endpoint yet: the client keeps its own list of the four.

| Method | Path | Change |
|---|---|---|
| POST | `/auth/register` | body adds optional `regionCode` (default TW); applied to the user at `/auth/register/verify-otp` |
| PATCH | `/users/me/region` | body `{ regionCode }`, `Idempotency-Key` header required, any signed-in role (EDIT_PROFILE). 200 `{ message: 'Region updated successfully' \| 'Region unchanged', data: <me profile> }`. Audit `user.region.change` `{from,to}` on a real change. Orders already placed never change region |
| GET | `/users/me` | `data.regionCode` (also in `/admin/users` items and `/cs/customers/:userId`) |
| POST | `/orders/checkout`, `/admin/orders/checkout` | body adds optional `regionCode`; absent = the buyer's chosen region (also for the admin on-behalf order). Response order view has `regionCode`. The order keeps it forever (database trigger) |
| GET | `/admin/accounting-export/{refund-cases,commission-ledger,wallet-transactions}` (+`/summary`) | new column `region` (appended after the original columns; read columns by header name, later phases append more, e.g. `self_dealing` for the commission ledger) (region of the order; empty when the row has no order: wallet payouts / adjustments); new optional query `region` (the tracking list does not take it) |

### Sub-accounts (C4)

A sub-account is a normal user row (own unique email, own password, own wallet) that points at its owner (`parentAccountId`) and sits under the owner in the rank tree (`referrerId` = owner). Up to 100 live sub-accounts per account (a sub-account can have its own 100), depth up to 20. Error codes (all `{ error: { code, message, details } }`): `SUB_ACCOUNT_LIMIT` 409 `{cap}`, `SUB_ACCOUNT_DEPTH_LIMIT` 409 `{maxDepth}`, `SUB_ACCOUNT_PARENT_INVALID` 409 `{reason: parent_not_active|staff_account}`, `SUB_ACCOUNT_HAS_CHILDREN` 409 (delete of an owner), `SUB_ACCOUNT_REPARENT_FORBIDDEN` 409, `SUB_ACCOUNT_INVITE_INVALID` 400 (unknown / used / revoked / expired token: one answer), `SUB_ACCOUNT_INVITE_NOT_FOUND` 404, `SUB_ACCOUNT_INVITE_LIMIT` 409 `{cap}`, `SUB_ACCOUNT_NOT_PENDING` 409, `SUB_ACCOUNT_DECLINED_RECENTLY` 409 `{retryAfterHours}`, `ACCOUNT_PENDING_ACTIVATION` 409; also `EMAIL_ALREADY_IN_USE` 409, `REGION_INVALID` 400, `USER_NOT_FOUND` 404.

| Method | Path | Who | Notes |
|---|---|---|---|
| POST | `/sub-accounts` | BUYER / SELLER (own account) | `Idempotency-Key` required, 10 per minute and a per-actor budget (setting `subAccountCreationsPerHour`, default 30, 429 `TOO_MANY_REQUESTS`). Body `{ email, fullName?, regionCode? }`. 201 `{ message, data: { id, email, fullName, regionCode, status, parentAccountId, rootAccountId, depth, setupMailSent (true only when a code was really mailed; the per-e-mail hourly cap can swallow it), createdAt } }` with `status: 'PENDING_ACTIVATION'`: the person at that e-mail has been mailed a 6-digit code; the account cannot log in, buy, earn, receive points or slots until they CLAIM it (below), it holds one of the owner's slots, and it expires after 7 days (slot returned, e-mail freed). The owner never receives the code, a token or a password. Region is not inherited (default TW) |
| GET | `/sub-accounts` | BUYER / SELLER | `?page&pageSize`. Envelope `{ data: [{ id, email, fullName, status (ACTIVE / LOCKED / PENDING_ACTIVATION), regionCode, subAccountCount, createdAt }], meta: { page, pageSize, total, totalPages, subAccountCount, cap, pendingCount } }`: my direct live sub-accounts only (no account id in the route). The counters are in `meta` (the global response interceptor keeps only `data` and `meta`) |
| POST | `/sub-accounts/invites` | BUYER / SELLER | `Idempotency-Key`, 10 per minute. 201 `data: { id, token, expiresAt, createdAt }`: the token is shown ONLY here (7 days, one use). The UI builds the link, e.g. `/register?invite=<token>` |
| GET | `/sub-accounts/invites` | BUYER / SELLER | `?page&pageSize`. Items `{ id, status: PENDING|USED|REVOKED|EXPIRED, expiresAt, usedByUserId, usedAt, revokedAt, createdAt }`, never the token |
| DELETE | `/sub-accounts/invites/:id` | BUYER / SELLER | `Idempotency-Key`. Own pending invite -> `{ id, status: 'REVOKED', changed: true }`; already used / revoked -> `changed: false`; someone else's -> 404 |
| POST | `/auth/register` | public | body adds optional `inviteToken` (not with `referrerCode`). Checked at start (400 `SUB_ACCOUNT_INVITE_INVALID`), consumed at `/auth/register/verify-otp`, which then returns the normal session of the new sub-account; 409 `SUB_ACCOUNT_LIMIT` there leaves the token usable |
| POST | `/auth/forgot-password/request-otp` + `/auth/forgot-password/reset` | public | CLAIM of an unclaimed (PENDING_ACTIVATION) sub-account: the existing forgot-password pair. request-otp mails the code to that address (same generic answer as ever); reset with `{ email, code, newPassword }` proves the mailbox, sets the holder's own password and turns the account ACTIVE under its owner (the owner is notified). The claim mail (template `SUB_ACCOUNT_CLAIM`) names the owner (his name, else his masked e-mail) and says how to accept or refuse. The claim is refused (400 `INVALID_OTP`) while the owner is suspended. Then the person logs in with `/auth/login` as usual |
| POST | `/auth/sub-account/decline` | public | `{ email, code }` (5 per minute): the person refuses the sub-account (the code is the one from the e-mail / request-otp). 200; the e-mail is freed and the owner's slot returned; that owner cannot reserve the same address again for 7 days (409 `SUB_ACCOUNT_DECLINED_RECENTLY`, `details.retryAfterHours` 168). Any bad e-mail or code: 400 `INVALID_OTP` (the work done differs slightly between a known and an unknown reservation: not equalised) |
| DELETE | `/sub-accounts/:id` | BUYER / SELLER | `Idempotency-Key`, 10 per minute. The owner WITHDRAWS one of his own unclaimed sub-accounts (e.g. a mistyped e-mail): `data: { id, status: 'WITHDRAWN', subAccountSlotReleased: true }`; slot and e-mail freed, audited (`user.sub_account.discard`, reason WITHDRAWN). Someone else's account, a plain account or an unknown id: 404 `USER_NOT_FOUND`; an account already confirmed: 409 `SUB_ACCOUNT_NOT_PENDING` |
| POST | `/admin/accounts/:id/discard-pending` | ADMIN, SUPER_ADMIN | `Idempotency-Key`; body `{ reason }` (3..500). Discards an unclaimed sub-account (audited `admin.user.sub_account.discard`, slot and e-mail freed); an account that is not PENDING_ACTIVATION: 409 `SUB_ACCOUNT_NOT_PENDING`; unknown: 404 |
| PATCH/POST | admin lock / unlock (`/admin/users/:id/lock`, `/unlock`, staff lock / unlock) | | on a PENDING_ACTIVATION account: 409 `ACCOUNT_PENDING_ACTIVATION` (discard it instead) |
| GET | `/admin/users`, `/cs/customers` | | the `status` filter also accepts `PENDING_ACTIVATION` |
| PATCH | `/admin/mlm/users/:userId/referrer` (target) | | the new referrer must be an ACTIVE account: a PENDING_ACTIVATION target answers 400 `REFERRER_INVALID`; a pending account is never paid a REFERRAL |
| POST | `/auth/register` | public | an e-mail with an unclaimed reservation is NOT blocked (no 409), and an ordinary registration NEVER becomes that sub-account: after the registration OTP the reservation is DISCARDED (the reservation and its slot are removed in the same transaction as the new account; a registration that fails keeps it) and the person registers as a normal account, with or without `referrerCode`. Becoming the sub-account takes the claim mail below or an invite link. An invite-token registration for an e-mail another owner reserved also succeeds and discards that reservation |
| POST | `/admin/accounts/:id/sub-accounts` | ADMIN, SUPER_ADMIN | `Idempotency-Key`; same per-actor budget. Same body plus `reason` (3..500 chars, audited as `admin.user.sub_account.create`). The account is ACTIVE at once (staff are trusted, reason audited) and the e-mail gets the set-password code |
| GET | `/admin/accounts/:id/sub-accounts` | ACCOUNTANT, ADMIN, SUPER_ADMIN | `?maxDepth=20 (1..50)&limit=200 (1..1000)`: nested live sub-accounts breadth first. `data: { account, items: [{ id, email, fullName, status, regionCode, subAccountCount, createdAt, parentAccountId, depth }], truncated, maxDepth, limit }` |
| GET | `/admin/accounts/:id/root` | same | `data: { id, email, parentAccountId, rootAccountId, isSubAccount, depth, root: { id, email, fullName } }` |
| GET | `/users/me`, `/admin/users` | | profile adds `parentAccountId` (null = normal account), `rootAccountId`, `subAccountCount` |
| GET | `/admin/accounting-export/commission-ledger` | | new LAST column `self_dealing` (`true` on the REFERRAL row an owner earned on its own sub-account's order; reversal rows show the original's value) |
| GET | `/admin/wash-trading-flags` | | new rule `SUB_ACCOUNT_REFERRAL` (filter `?rule=`): an order of a sub-account became sales-eligible. Flag only, nothing is blocked |
| POST | `/sub-accounts/invites` (response) | | the token is not kept in the idempotency store: replaying the same `Idempotency-Key` returns the same invite with `token: null` (create a new invite if the token was lost) |
| PATCH | `/admin/mlm/users/:userId/referrer` | | a sub-account answers 409 `SUB_ACCOUNT_REPARENT_FORBIDDEN` |

Settings (SUPER_ADMIN, `PUT /admin/settings/:key`): `maxSubAccountsPerAccount` (default 100), `maxSubAccountDepth` (default 20), `subAccountCreationsPerHour` (default 30, per actor); lowering binds new creations only. A new user status `PENDING_ACTIVATION` appears in `status` fields (lists, `/admin/users`).

Notes (round 4): the 409 `SUB_ACCOUNT_DECLINED_RECENTLY` message is neutral ("a sub-account for that e-mail was declined, withdrawn or discarded recently"): it no longer says who removed the reservation; the code and `details.retryAfterHours` are unchanged. Deleting an unclaimed sub-account sends nothing to that address (the in-app notification center has no e-mail channel).

Notes (round 3): (1) the claim code is bound to the account it was issued for and is dropped when the reservation ends (decline, withdraw, expiry, admin discard / delete, registration that replaces it): a stale code never resets another account's password, and a password reset is one conditional write that needs the account to be ACTIVE. (2) The 7-day per (owner, e-mail) cooldown now follows a decline, an owner withdraw and an admin discard (not an expiry): the same owner gets 409 `SUB_ACCOUNT_DECLINED_RECENTLY` for that address, other addresses and other owners are unaffected. (3) `/auth/register` while the per-e-mail request cap is on: a legitimate re-submit is IGNORED (no new code, no change of the stored data), so the code already mailed creates the account from the FIRST submission's data (name, referral code, region, invite token); the password is always chosen by the mailbox holder at `/auth/register/verify-otp`. Relevant when someone re-submits (e.g. plain first, then with an invite token) within the cap window: wait for the window or use the mailed code. (4) `/cs/customers?status=` with a value other than ACTIVE, LOCKED, PENDING_ACTIVATION is now 400 (it used to be a 200 with the filter silently ignored). (5) Deleting an unclaimed sub-account as an admin sends no "account deleted" mail.

Unconfirmed: whether the client accepts this claim step for owner-created sub-accounts (decisions.md), and whether the whole tree under one root should have a size cap (the client's rule is 100 per account; no tree cap was added).


### Dividend automatic credit (C5) — `/admin/dividend/settlements`, `/dividend/credits`

Guard settings (read with `GET /admin/settings`, changed with `PUT /admin/settings/:key`, SUPER_ADMIN, reason required, history kept):
- `dividendAutoCreditEnabled` (bool, default false): the master switch. Off = nothing is written anywhere.
- `dividendAutoCreditFromQuarter` (int or null, default null, encoded `YYYYQ`: `20264` = 2026 Q4; year 2000..2100, last digit 1..4; anything else is `400 SETTING_INVALID`): the FIRST quarter that may be settled. Null = nothing is settled even with the switch on. Quarters before it are never settled. Both settings are read from the database on every check (no cache).

Routes:
- `GET /admin/dividend/settlements?page&pageSize` (VIEW_MLM_COMSN): `data[]` settlements (newest quarter first: `quarter`, `status` RUNNING|COMPLETED|FAILED, `pool`, `remainder`, `paidTotal`, `companyRetained`, `counts`, `fxRateTwdUsd`, `pointUsdValue`, `lockAt`, `snapshotAt`, `reportHash`, ...; money as `{cents, amount}`); `meta` = pagination plus `meta.autoCredit = { enabled, fromQuarter ('2026Q4' | null), fromQuarterCode (20264 | null), armed }`, where `armed` is true only when the switch is on AND the first quarter is set. The UI shows these on the settlements screen (the same values are in `GET /admin/settings`).
- `GET /admin/dividend/settlements/:quarter?page&pageSize&status=` (VIEW_MLM_COMSN): `data = { settlement, items[] }`, `meta` pagination. 404 `DIVIDEND_SETTLEMENT_NOT_FOUND`.
- `POST /admin/dividend/settlements/:quarter/run` (CONFIG_MLM, SUPER_ADMIN only, `Idempotency-Key`; synchronous, 200): `data = { quarter, outcome COMPLETED|ALREADY_COMPLETED|PARTIAL, settlementId, snapshotCreated, credited, skipped, pending, errors }`. 409 codes: `DIVIDEND_AUTO_CREDIT_DISABLED` (switch off), `DIVIDEND_AUTO_CREDIT_FROM_REQUIRED` (switch on, first quarter not set), `DIVIDEND_QUARTER_BEFORE_START` (details `{ quarter, fromQuarter }`), `DIVIDEND_QUARTER_NOT_LOCKED` (details `lockAt`), `DIVIDEND_SETTLEMENT_FAILED`. 400 `DIVIDEND_INPUT_INVALID` for a malformed quarter.
- `GET /dividend/credits?page&pageSize&quarter` and `GET /dividend/credits/:id` (VIEW_WALLET): the signed-in account's own lines only; another account's id is `404 DIVIDEND_CREDIT_NOT_FOUND`.
- Export: `GET /admin/accounting-export/dividend-settlements[?quarter=]` (+ `/summary`), columns `quarter,user_id,user_name,user_email,slots,amount_twd,points,wallet_tx_id,status,credited_taipei,credited_utc`, TOTAL lines per status plus `TOTAL ITEMS`, `TOTAL POOL`, `TOTAL REMAINDER`.
- Wallet transaction reason `DIVIDEND` (refType `dividend_settlement_item`, refId = item id); notification types `DIVIDEND_CREDITED`, `DIVIDEND_SETTLEMENT_FAILED`; audit actions `admin.dividend.settlement.*`.

#### C5 fix round 2 additions
- Admin detail items carry `attempts` (failed runs of that item) and `lastError`; `settlement.counts.failing` = PENDING items with at least one failed run; `settlement.meta.stuckAlertedAt` / `stuckItemId` once the "blocked" alert went out (an item failing 5 runs in a row; the settlement stays RUNNING).
- Run route extra 409: `DIVIDEND_FX_RATE_UNUSABLE` (the TWD to USD rate is missing, invalid or older than 7 days: nothing is written).
- New notification type `DIVIDEND_SETTLEMENT_BLOCKED` (ACCOUNTANT / ADMIN / SUPER_ADMIN; meta `quarter`, `reason` = ITEM_STUCK | FX_STALE | FX_MISSING_OR_INVALID).
- Audit: `admin.dividend.settlement.armed|disarmed|blocked|fx_refused`; item, completion and run rows carry the actor (`SYSTEM` for the cron, the user for the run route); refused or no-op manual runs write `admin.dividend.settlement.run` with outcome `denied` (reason = the error code) or `success`.
