# Business Rules & Validation — MQ Backend

## 1. User & Account

### Business Rules

| # | Rule | Mô tả |
|---|------|--------|
| U-01 | Đăng ký qua email + OTP | Phải xác thực email trước khi tạo account |
| U-02 | Referrer code chỉ set 1 lần | Không thể thay đổi upline sau khi đăng ký |
| U-03 | Mỗi email chỉ 1 account | Email là unique identifier |
| U-04 | OTP có hiệu lực 10 phút | Hết hạn phải resend |
| U-05 | Dual-control cho role assignment | Thay đổi role cần SUPER_ADMIN approve |
| U-06 | User DELETED không thể login | Soft-delete, data vẫn tồn tại |
| U-07 | Wallet PIN là level-2 auth | Giao dịch ví cần verify PIN |

### Validation Rules

| Field | Rule |
|-------|------|
| email | Required, max 320 chars, valid email format, unique |
| password | Required, min 8 chars, must contain uppercase + lowercase + number |
| fullName | Optional, max 200 chars |
| referrerCode | Optional, exactly 8 chars alphanumeric, must exist in DB |
| OTP | Required, 6 digits |

---

## 2. Shop

### Business Rules

| # | Rule |
|---|------|
| S-01 | Chỉ user có role BUYER mới có thể upgrade lên SELLER |
| S-02 | Mỗi SELLER chỉ sở hữu 1 shop |
| S-03 | Shop phải được ADMIN/SUPER_ADMIN approve trước khi bán hàng |
| S-04 | Shop REJECTED có thể submit lại sau khi sửa thông tin |
| S-05 | Shop bị SUSPEND → tất cả products bị ẩn khỏi catalog |
| S-06 | Staff (WAREHOUSE/CS/ACCOUNTANT) thuộc 1 shop duy nhất |

### Validation Rules

| Field | Rule |
|-------|------|
| name | Required, max 200 chars |
| slug | Auto-gen from name, unique |
| phone | Optional, max 20 chars |
| address | Optional, max text |
| documents | JSONB, chứa URL giấy tờ kinh doanh |

---

## 3. Products

### Business Rules

| # | Rule |
|---|------|
| P-01 | Product lifecycle: DRAFT → PENDING → ACTIVE / REJECTED |
| P-02 | Chỉ ACTIVE products hiển thị trên catalog public |
| P-03 | Seller chỉ edit được product của shop mình |
| P-04 | Admin có thể approve/reject bất kỳ product nào |
| P-05 | Delete product = soft-archive, không xóa vĩnh viễn |
| P-06 | Product phải thuộc 1 category |
| P-07 | Giá tính bằng TWD (New Taiwan Dollar) |

### Validation Rules

| Field | Rule |
|-------|------|
| name | Required, max 500 chars |
| price | Required, > 0, max 12 digits |
| category_id | Required, must exist |
| images | Array of URLs, max 10 |
| sku | Optional, max 100 chars |

---

## 4. Inventory

### Business Rules

| # | Rule |
|---|------|
| I-01 | Tồn kho = available + reserved + damaged |
| I-02 | Checkout: available → reserved (atomic) |
| I-03 | Cancel/RMA: reserved → available |
| I-04 | Delivered: reserved -= qty (stock consumed) |
| I-05 | Mọi thay đổi tồn kho đều ghi StockLedger |
| I-06 | Transfer giữa 2 kho: source OUT → dest IN |
| I-07 | Không cho phép available < 0 |
| I-09 | Duyệt phiếu kho / chuyển kho khóa dòng phiếu (`pessimistic_write`) và kiểm lại trạng thái; unique `stock_ledger(slip_item_id, type)` (nếu không có dữ liệu trùng) |
| I-10 | Nhận chuyển kho: phải nhận đủ số lượng đã gửi (so sánh tổng theo SKU; DTO tạo/nhận chuyển kho từ chối SKU trùng) và SKU phải tồn tại ở shop đích, nếu không trả 422 `INVENTORY_TRANSFER_RECEIVE_MISMATCH` và không áp dụng gì. Chuyển kho IN_TRANSIT không hủy được |
| I-08 | Inventory slip types: STOCK_IN, STOCK_OUT, ADJUSTMENT |

### Edge Cases

- **Race condition khi checkout**: Dùng optimistic lock hoặc `UPDATE ... WHERE available >= :qty`
- **Concurrent transfer**: Serializable transaction cho transfer operations
- **Negative stock**: Application-level check + DB constraint `available >= 0`

---

## 5. Orders

### Business Rules

| # | Rule |
|---|------|
| O-01 | Checkout chỉ cho items thuộc 1 shop duy nhất |
| O-02 | COD → status bắt đầu PENDING; MOCK → bắt đầu PAID |
| O-03 | Cancel chỉ được trước SHIPPED. Buyer/seller chỉ hủy được đơn PENDING; đơn PAID/CONFIRMED/PACKED chỉ staff có CANCEL_ORDER (scope ALL/APPROVE: CS, Admin) hủy được, bắt buộc có lý do |
| O-04 | Status flow phải tuân theo ORDER_STATUS_TRANSITIONS |
| O-05 | Seller cancel → gửi email thông báo buyer |
| O-06 | Sales-eligible (paid + delivered + RMA window + no active RMA) → referral / rank / settlement |
| O-07 | Settlement tạo khi `salesEligibleAt` (không tạo ngay lúc DELIVERED) |
| O-08 | Checkout là idempotent (Idempotency-Key header) |
| O-09 | Shipping quote = preview, không reserve stock |
| O-11 | Hủy đơn PAID/CONFIRMED/PACKED ghi 1 dòng `order_refund_obligations` (OPEN, amount = tổng đơn, unique theo order) + audit `order.refund_obligation.open` + thông báo buyer/shop; không có chuyển động ví, tồn kho vẫn trả lại |
| O-12 | Mọi thao tác ghi trạng thái đơn (upload bill, reject/dispute bill, escalate, purge bill, cron hủy) đọc lại đơn với `pessimistic_write` và kiểm lại trạng thái trước khi lưu; việc chậm (sharp/S3) làm trước khi khóa |
| O-13 | Cron hủy đơn chưa có bill kiểm lại "PENDING + chưa bill + chưa purge" dưới khóa |
| O-14 | Đơn PENDING đã có bill: mặc định KHÔNG tự hủy; chỉ tự hủy khi setting `proofStaleAutoCancelDays` được đặt (CR-R5). Bill của đơn chưa hoàn thành không bao giờ bị xóa (CR-R7, trước đây: không xóa bill hiện hành của đơn PENDING); sau 48h gắn cờ escalate cho Admin/CS như cũ. `ORDER_PENDING_EXPIRE_DAYS` (30) vẫn chưa dùng |
| O-15 | Mã đơn `ORD-YYYYMMDD-` + 8 hex; trùng mã thì thử lại cả transaction tối đa 3 lần |
| O-16 | Checkout chỉ nhận variant của sản phẩm `ACTIVE` (HIDDEN/REJECTED/PENDING hoặc thiếu sản phẩm -> 409 `PRODUCT_NOT_ACTIVE`) |
| O-10 | REFUNDED → clear `salesEligibleAt`; void settlement `PENDING_RECONCILE` |

### Order Status Transitions

```
PENDING → CONFIRMED (seller)
PAID → CONFIRMED (seller)
CONFIRMED → PACKED (seller)
PACKED → SHIPPED (seller)
SHIPPED → DELIVERED (seller)

PENDING → CANCELLED (buyer, seller, staff)
PAID/CONFIRMED/PACKED → CANCELLED (chỉ staff CANCEL_ORDER; ghi refund obligation)
DELIVERED → RMA flow
```

### Validation Rules

| Field | Rule |
|-------|------|
| items | Required, non-empty array |
| items[].variantId | Required, valid UUID, must exist |
| items[].quantity | Required, integer ≥ 1 |
| shippingAddress | Required object |
| shippingAddress.fullName | Required, max 200 chars |
| shippingAddress.phone | Required, valid phone |
| shippingAddress.address | Required |
| paymentMethod | Required, enum: COD / MOCK |
| Idempotency-Key | Required header, UUID v4 |

---

## 6. RMA (Trả hàng / Hoàn tiền)

Seller-first; tiền hoàn **ngoài app**. Chi tiết: plan `rma_seller-first_flow_201a7262`.

### Business Rules

| # | Rule |
|---|------|
| R-01 | Chỉ tạo RMA khi order status = DELIVERED |
| R-02 | Trong vòng 7 ngày kể từ `delivered_at` |
| R-03 | Evidence lúc tạo: optional (max 5 ảnh) |
| R-04 | Seller approve → RMA `APPROVED` + order `REFUND_APPROVED` |
| R-05 | Accept return → `REFUND_PENDING` → refund proof → `REFUND_SENT` → buyer confirm → `COMPLETED` + order `REFUNDED` + emit `ORDER_REFUNDED` |
| R-06 | Reject return → `RETURN_REJECTED` → dispute hoặc hết hạn → `GOODS_RETURN_*` → buyer confirm hàng → `CLOSED` + order `DELIVERED` |
| R-07 | Admin uphold reject = `GOODS_RETURN_PENDING` (không đóng thẳng — tránh mất tiền+hàng) |
| R-08 | Tồn kho: không auto-restock; seller tự cập nhật nếu bán lại |

---

## 7. MLM & Commission

### Business Rules — MLM Tree

| # | Rule |
|---|------|
| M-01 | User đăng ký với referrerCode → upline (F1) |
| M-02 | Closure table lưu toàn bộ ancestor-descendant |
| M-03 | Max depth: 20 levels |
| M-04 | Max nodes per tree query: 500 |
| M-05 | Rank 0 = chưa trở thành NPP (Nhà phân phối) |
| M-06 | Rank promotion dựa trên rules (cron monthly) |
| M-07 | Khi user bị delete → remove từ MLM closure |

### Business Rules — Commission

| # | Rule |
|---|------|
| C-01 | Referral: khi order **sales-eligible**, subtotal ≥ 2000 TWD (không credit ngay lúc DELIVERED) |
| C-02 | Referral rate: theo rank config (hoặc per-user override), cap 10% |
| C-03 | Team commission: cho upline rank cao hơn F1 (differential) |
| C-04 | Global fund: 2% doanh số platform → chia cho top ranks |
| C-05 | 全勤獎 (LOYALTY, MQ-08): **mặc định tắt**, Super Admin bật ở Cài đặt (`loyaltyBonusEnabled`, bắt buộc lý do). Khi bật: mỗi tháng GMT+8 có ít nhất một đơn đơn lẻ ≥ 2,000 TWD, 12 tháng liên tiếp → 28,000 TWD, lặp lại sau mỗi 12 tháng. Chỉ đếm từ tháng bật (bật lại thì đếm lại). Chuỗi tính từ đơn hàng mỗi lần chạy job tháng; cột `users.consecutive_qualifying_months` / `last_loyalty_qualified_month` giữ dữ liệu cũ, không dùng. Hoàn đơn làm một trong 12 tháng không còn đơn đủ điều kiện → thu hồi toàn bộ (kể cả khi đã tắt) |
| C-06 | Commission PENDING → CREDITED (credit vào ví) |
| C-07 | Commission có thể VOID nếu order bị cancel/refund. Đảo hoa hồng CREDITED trừ ĐÚNG số điểm (PTS) đã cộng (đọc từ giao dịch ví cộng / `meta.points`, không tính lại từ TWD hay tỷ giá hiện tại); hàm đảo dùng cho cả 4 loại, hiện chỉ REFERRAL có `source_order_id` nên chỉ REFERRAL được kích hoạt theo đơn hoàn. Dòng PENDING chỉ bị VOID. Khóa dòng ledger (`pessimistic_write`) khi đảo để không ghi VOID đè CREDITED do flush |
| C-09 | Đảo thiếu số dư (available < điểm đã cộng): fail closed, không trừ một phần, không âm; dòng giữ CREDITED với `meta.reversalPending=true` + `reversalPendingReason`, audit DB `commission.reversal.failed`, báo admin (`COMMISSION_JOB_FAILED`); thử lại bằng cron hàng giờ (`retryPendingReversals`, phút 17; chỉ audit, không báo lại) và ở lần đảo kế tiếp của cùng đơn. Không có sổ nợ |  **C1-1 supersedes the single trigger: the refund event now fires after commit for full AND partial refunds, the reversal is state based per (row, order) and the hourly sweep reads `orders.commission_refund_applied_cents` (see CR-C1-1).**
| C-10 | Đơn trở thành sales-eligible khi kỳ chứa `sales_eligible_at` đã có batch COMPLETED (tháng: TEAM; quý: GLOBAL) được ghi audit `commission.late_order` và xem qua `GET /admin/commission/periods/late-orders?period=YYYY-MM|YYYYQn` (chỉ đọc; không đổi ai được trả). Bản ghi `commission.late_order`, `commission.reversal.failed`, `admin.wallet.payout.unreconciled` được loại khỏi job dọn audit 90 ngày |
| C-11 | Overview tháng, báo cáo hoa hồng và cây MLM tách hoa hồng PENDING (đang giữ do `COMMISSION_PAYOUT_HOLD`) ra `pendingAmount`/`pending`; các trường cũ chỉ tính CREDITED |
| C-12 | `ensureSeeded` của rank config chỉ thêm rank còn thiếu (INSERT ... ON CONFLICT DO NOTHING); không bao giờ ghi đè tên/`globalFundTier`/% mà admin đã sửa |
| C-08 | Monthly calculation chạy bằng cron job |

### Commission Types

| Type | Trigger | Công thức |
|------|---------|-----------|
| REFERRAL | Order sales-eligible | `order.subtotal × referralRate` |
| TEAM | Order delivered (F2+) | Differential engine (rank gap) |
| GLOBAL | Monthly cron | `2% × platform_revenue / eligible_users` |
| LOYALTY | Monthly cron | 28,000 TWD khi đủ 12 tháng; chỉ khi bật (C-05) |

---

## 8. Wallet

### Business Rules

| # | Rule |
|---|------|
| W-01 | Mỗi user có 1 wallet (auto-create khi cần) |
| W-02 | Bất biến số dư: `balance = available + frozen` (KHÔNG phải ΣIN − ΣOUT: rút tiền ghi OUT hai lần, lúc freeze và lúc complete). `available >= 0` và `frozen >= 0` (CHECK `chk_wallets_balances_non_negative`, NOT VALID) |
| W-03 | Rút tiền: balance → frozen (WITHDRAW_FREEZE) |
| W-04 | Approve rút: frozen → 0 + OUT (WITHDRAW_COMPLETE) |
| W-05 | Reject rút: frozen → balance (WITHDRAW_RELEASE) |
| W-06 | P2P transfer: sender OUT, receiver IN |
| W-07 | Commission credit: IN với reason tương ứng |
| W-08 | Không được rút nếu balance < amount |
| W-09 | Wallet PIN required cho rút tiền và P2P |
| W-10 | Manual adjust (admin) — luôn ghi audit log; `POST /admin/wallet/adjust` bắt buộc header `Idempotency-Key` (replay không cộng/trừ hai lần) |
| W-11 | PIN ví, OTP đặt PIN ví và OTP đặt lại mật khẩu: tối đa 5 lần sai, sau đó khóa 15 phút (bộ đếm Redis theo user, theo email với đặt lại mật khẩu; đúng thì reset bộ đếm). PIN dùng chung một bộ đếm cho chuyển điểm, rút điểm, đổi bank-info và QR của shop. Mỗi lần sai ghi audit |
| W-12 | Chi rút điểm (`process`): khóa dòng và đổi APPROVED -> PROCESSING (commit) TRƯỚC khi gọi cổng; lần gọi thứ hai nhận 409 và không bao giờ tới cổng. Cổng nhận `amountPts` (điểm bị trừ) và `fiatAmountTwd` (số TWD phải chuyển, bắt buộc > 0; cổng thật PHẢI dùng `fiatAmountTwd` và `payoutId` làm idempotency key). Cổng lỗi -> PAY_FAILED + trả frozen. Cổng thành công nhưng quyết toán ví lỗi -> PAID_UNRECONCILED (giữ `gatewayRef`, audit `admin.wallet.payout.unreconciled`, báo staff) cần đối soát tay; cổng ném lỗi (không rõ kết quả) cũng để PROCESSING + audit + báo staff, không tự gửi lại; PROCESSING còn lại sau sự cố cũng cần đối soát tay (frozen vẫn giữ nguyên) |
| W-13 | `approve` và `reject` rút điểm cùng khóa dòng và kiểm tra lại PENDING trong khóa: lệnh duyệt cũ không ghi đè REJECTED |

### Validation

| Field | Rule |
|-------|------|
| amount | Required, > 0 |
| walletPin | Required cho P2P và payout |
| bankInfo | Required cho payout (JSONB: bank, account, name) |

---

## 9. Marketing & Promotions

### Business Rules

| # | Rule |
|---|------|
| MK-01 | Promotion có thời gian bắt đầu/kết thúc |
| MK-02 | Chỉ 1 promotion per order (highest value) |
| MK-03 | Promotion scope: PRODUCT / CATEGORY / ORDER |
| MK-04 | Min order amount có thể set |
| MK-05 | Max discount cap (cho PERCENT type) |
| MK-06 | Banner sort_order quyết định thứ tự hiển thị |

---

## 10. Edge Cases Tổng hợp

| Scenario | Xử lý |
|----------|--------|
| Duplicate checkout (cùng Idempotency-Key) | Trả lại response cũ, không tạo order mới |
| Concurrent stock deduction | Optimistic lock / atomic UPDATE WHERE |
| User đăng ký 2 lần cùng email | OTP flow chặn — email đã có pending registration |
| Order cancel sau khi commission đã credit | Commission status → VOID, debit wallet |
| Seller delete account khi có orders | Block delete, yêu cầu xử lý hết orders |
| Transfer to self (P2P) | Validation block — sender ≠ receiver |
| Payout request khi balance=0 | Reject với INSUFFICIENT_BALANCE |
| RMA after 7 days | Reject với RMA_EXPIRED |
| Referrer code invalid | Registration vẫn thành công, referrerId = null |
| Multiple concurrent refresh token requests | Share lock — chỉ 1 refresh execute, others reuse result |

---

## 11. Finance — Platform Fee

### Business Rules

| # | Rule |
|---|------|
| F-01 | Platform fee (%) khấu trừ từ mỗi order khi settlement |
| F-02 | FinanceConfig lưu fee hiện tại + lịch sử thay đổi |
| F-03 | Seller payout = order total - platform fee - shipping |
| F-04 | Payout batch: admin tạo đợt payout cho nhiều seller |
| F-05 | Landing cost = giá sản phẩm + shipping + tax + platform fee |
| F-06 | `platformFeePercent` và `commissionPercent` phải là số trong [0, 100] (400 nếu ngoài khoảng). Tỷ giá FX (1 TWD = x): USD/MYR/SGD tối đa 10, VND tối đa 100000, > 0 (chặn gõ nhầm, ~100x tỷ giá thật) |
| F-07 | Phiếu đối soát seller: tạo (khóa settlements, kiểm tra còn PENDING_RECONCILE, tạo phiếu + items, chuyển INCLUDED_IN_PAYOUT) là MỘT transaction; duyệt/từ chối khóa phiếu và kiểm tra lại PENDING. Từ chối xóa `seller_payout_items` của phiếu và đưa settlement INCLUDED_IN_PAYOUT về PENDING_RECONCILE (settlement đã VOIDED không bị hồi sinh) để có thể lập phiếu lại; danh sách settlement bị gỡ nằm trong audit `admin.finance.payout.reject` (`meta.settlementIds`). Phiếu REJECTED không còn items |

---

## 12. Phân quyền duyệt (Maker-Checker)

| # | Rule |
|---|------|
| AZ-01 | Role scope `APPROVE` chỉ ghi được trên route duyệt/từ chối/đánh dấu (`@ApprovalAction`); không ghi trực tiếp |
| AZ-02 | Finance config: tạo = SUPER_ADMIN; duyệt/từ chối = ACCOUNTANT hoặc SUPER_ADMIN, không phải người tạo (SUPER_ADMIN được tự duyệt, có audit `selfApproved`) |
| AZ-03 | Phiếu đối soát seller: tạo = SUPER_ADMIN; duyệt/từ chối = ACCOUNTANT, ADMIN, SUPER_ADMIN, không phải người tạo (trừ SUPER_ADMIN) |
| AZ-04 | Rút điểm: duyệt/từ chối = ACCOUNTANT, ADMIN, SUPER_ADMIN, không phải người yêu cầu (trừ SUPER_ADMIN); chi (process) = SUPER_ADMIN |
| AZ-05 | Mark phí sàn đã thu: ACCOUNTANT, SUPER_ADMIN (SELLER/ADMIN không). Mark kỳ hoa hồng đã trả (`APPROVE_MLM`): ACCOUNTANT, SUPER_ADMIN (ADMIN không) |
| AZ-06 | Adjust điểm, chạy hoa hồng tháng/quý, flush, FX, backup, RBAC override: chỉ SUPER_ADMIN |
| AZ-07 | Duyệt shop/sản phẩm/khuyến mãi/DSAR: ADMIN, SUPER_ADMIN |
| AZ-08 | Seller chỉ đọc phiếu đối soát và mark phí sàn của shop mình; chỉ tìm khách đã mua tại shop mình |
| AZ-09 | WAREHOUSE/CS cập nhật trạng thái đơn chỉ tới PACKED/SHIPPED; CONFIRMED/DELIVERED cần quyền xác nhận thanh toán (SELLER/ADMIN/SUPER_ADMIN) |
| AZ-10 | RMA force-complete / force-close-* / force-receive / force-accept-return / force-refund-sent / mark-refunded: ADMIN, SUPER_ADMIN (resolve-dispute vẫn CS) |
| AZ-11 | Chuyển kho: kho nguồn/đích phải thuộc shop người gọi (trừ ALL scope) |
| AZ-12 | Đổi tài khoản ngân hàng hoặc QR thanh toán của shop cần PIN ví (6 số) và được audit |

Chi tiết kỹ thuật và bảng role x hành động: `security.md` mục 2.4a.

## 13. Phase 3 rules

| # | Rule |
|---|------|
| P3-01 | RMA refund amount (S3): the whole order `total` and `currency` are recorded on the RMA at approve (`refundAmount`, `refundCurrency` in RMA views). Information only; the platform moves no money. |
| P3-02 | Payout resolve: SUPER_ADMIN may close a `PROCESSING` or `PAID_UNRECONCILED` payout as `COMPLETED` (consumes frozen funds; needs a gateway reference if none) or `FAILED` (releases frozen funds, status `PAY_FAILED`; refused with 409 when the row is PAID_UNRECONCILED or has a gateway reference). Repeating the same outcome is a no-op; the opposite outcome on a resolved row is 409. A note (3-500 chars) is mandatory and audited. |
| P3-03 | Refund obligations (M9) are listed read-only for ACCOUNTANT, ADMIN, SUPER_ADMIN (`GET /admin/orders/refund-obligations`). Marking one refunded is not implemented (client decision pending). |
| P3-04 | Wash-trading signals are flags for review only: no blocking, no change to commission or payouts. |
| P3-05 | A review hidden by a moderator cannot be deleted by its author. |
| P3-06 | A category cannot be moved under itself or one of its descendants. |
| P3-07 | Checkout accepts at most 50 lines and quantity 1..9999 per line. |

## 14. CR 11/11 phase A rules (client-answered parts)

| # | Rule |
|---|------|
| CR-R1 | 全勤獎 bị gỡ ở CR 11/11, khôi phục ở MQ-08 (C-05): mặc định tắt. Monthly job: `computeSnapshots` + `payTeamBonuses` + `payLoyalty` (không làm gì khi tắt). |
| CR-R2a | System settings (`system_settings`, typed registry in `modules/settings/settings.registry.ts`): `dividendEditWindowDays` (int 0..365, null allowed), `proofStaleAutoCancelDays` (int 1..365, null = disabled), `maxSlotsPerAccount`, `maxTotalSlots` (int >= 1, null = no cap). Write needs a reason, is audited (`admin.settings.update`) and appends to `system_settings_history`. Unknown keys 404, schema violations 400. **`dividendEditWindowDays` has no client value: it is stored as null and read as 0** (a quarter locks at 00:01 Asia/Taipei of the day after it ends; the admin can raise it any time). |
| CR-R4 | The buyer pays `payableAmount` in `payableCurrency` = the order's `displayTotal` / `displayCurrency` with the FX rate locked at order creation (`fxRateLocked` = `fxRate`; later rate changes never move it). The TWD `total` is the internal ledger amount. Orders without a snapshot are payable in their own currency (TWD) with `fxRateLocked = null`. Checkout notifications, the order-placed email and the cancel refund note use the payable amount. |
| CR-R5 | Stale bills (job `stale-bill-orders`, 09:00 Asia/Taipei): a PENDING order with a live, unpurged bill that the seller has not rejected and whose bill clock is more than 24 h old gets one in-app reminder to the seller per order per Taipei day (claim on `orders.stale_bill_reminded_on`). After 48 h the existing escalation flag (`payment_escalated_at`, "needs handling") is set through the existing path. With `proofStaleAutoCancelDays` = N (not null) an order whose bill clock is >= N x 24 h old is cancelled: row lock, re-check (PENDING, bill present, clock old enough, not purged, not rejected), stock released once, history row, audit `order.auto_cancel_stale_bill` (kept as a money action, 365 d), buyer (in-app + email) and seller notified. **Bill clock** = the first proof (`payment_first_proof_at`), or, after ANY rejection (seller or admin/CS; the upload stamps `payment_reuploaded_at` when the bill it replaces carried a rejection), that re-upload time (rows from before the column fall back to `payment_proof_uploaded_at` when `payment_reject_count` > 0): a late re-upload gets a full new wait, escalated orders included (proof d0, reject d1, re-upload d9, N=7: not cancelled before d16). Default null = off. **Single threshold reading**: follow-up D5 (separate warning threshold) is unanswered, so only the auto-cancel threshold exists. |
| CR-R6 | Daily backup at 23:00 Asia/Taipei when `BACKUP_DAILY_ENABLED=true` (default false): system actor (`created_by` = all-zero UUID, `scheduled = true`), skipped when a backup is queued/running or a scheduled one already exists today (Taipei day), serialised by an advisory lock. The newest 7 successful scheduled backups keep their file; older scheduled ones lose the stored file (`pruned_at`, row kept). Manual backups are never pruned. |
| CR-R7 | Payment proofs (current bill and superseded bill history): **C1-5 (client D7/E2) keeps them 2 years**. DELIVERED order: from `delivered_at` + 2 years + 1 day (Asia/Taipei calendar date; completed 2026-11-15 -> deletable from 2028-11-16 00:00 Taipei; a 29 February start has its anniversary on 1 March, deletable from 2 March). CANCELLED / REFUNDED / REFUND_APPROVED order: the same rule from the cancel / refund date = the latest `order_status_history` row whose `to_status` is the order's current status (fallback `orders.updated_at` for legacy rows). ONE notice, 30 days before the deletion day (stamp `notice_before_30d_at`; the 15-day notice and `notice_before_15d_at` are no longer used, the column stays; a 30-day stamp older than the new window is ignored). In-flight orders (PENDING, PAID, CONFIRMED, PACKED, SHIPPED) and orders with an open RMA / dispute are never purged. RMA evidence and refund proofs keep the 60-day / 30-45-day rule. Money audit rows stay 365 days (S1). Bills already purged under earlier rules cannot be restored. The order view shows `paymentProofRetention.deleteAt` only for DELIVERED orders. |
| CR-R2b | Dividend (加盟主分紅) rate history `dividend_rates`: default 10% while empty (not seeded). A new rate needs an effective date (Asia/Taipei calendar day) that is today or later, is chosen by the reward date of each order (`orders.sales_eligible_at`, Asia/Taipei day), and is immutable (DB trigger: no UPDATE/DELETE, no past date). A date that already applies cannot get another row; two rows for one FUTURE date: the later one wins. Rates are stored as basis points (12.5% = 1250). |
| CR-R2c | Slot allocations per root account (a user id; sub-accounts do not exist yet) in append-only versions `dividend_slot_entries`: each write sets the number of slots from a quarter on (default the current quarter; no future quarter). The count of quarter Q = the latest version with quarter <= Q (the number at the END of the quarter, never an average: 1 -> 3 slots uses 3). Optional `expires_at`: the account counts 0 once `expires_at <= end of Q` (no older version is resurrected). Transfer = two linked legs (`TRANSFER_OUT` / `TRANSFER_IN`, same `transfer_id`) in one transaction; only non-expiring slots can be transferred; refused when either account already has a version in a LATER quarter than the transfer quarter (the legs would stop cancelling out), transfer at the latest quarter instead. Caps `maxSlotsPerAccount` / `maxTotalSlots` (settings, null = none) bind NEW writes only (lowering is always allowed). All slot writes are serialised by one advisory lock. |
| CR-R8 | A quarter locks at 00:01 Asia/Taipei of day T+XX+1 (T = last day of the quarter, XX = `dividendEditWindowDays` read as 0 when null), i.e. `end + XX days + 1 min`. Locked = every slot edit/transfer for that quarter is rejected with `DIVIDEND_QUARTER_LOCKED`. **A locked quarter never reopens**: the lock is evaluated against the history of XX (raising XX later does not unlock; lowering XX locks at the moment of the change). Rates are immutable for the same reason. |
| CR-R2d | Calculation (`dividend-calc.ts`, integer cents + BigInt): pool of a rate interval = floor(sales base x rate); pool = sum of the interval pools; share of an account = floor(pool x slots / total slots) in WHOLE NTD; remainder = pool - sum(shares) is reported on its own line ("khoản thu từ tính toán chênh lệch"); no slot at all => fund 0 (the raw pool is still shown). Invariant: sum(shares) + remainder == pool exactly. Sales base per order = total - shipping - COMPLETED partial refunds, never below 0; orders counted: status DELIVERED with `sales_eligible_at` in the quarter; CANCELLED / REFUNDED excluded, REFUND_APPROVED (refund pending) left out and counted in `excluded.pendingRefundOrders`. The tax switch and the discount of the 11/11 analysis are out of scope (no data). |
| CR-R2d-lock | **Report stability for a locked quarter**: once the quarter is locked (R8), the sales base subtracts only completed refunds whose RMA completion time (`rma_requests.status_changed_at`) is <= the lock instant; refunds completed later are shown in `refundsAfterLock` (informational, `appliedToPool: false`) and do not change the pool. An unlocked quarter counts all completed refunds. **Known limits (the pool of a locked quarter can still change)**: (a) a FULL refund after the lock still removes the order (its `sales_eligible_at` is cleared by the existing refund path) and the report shows no signal for it; (b) an order that becomes sales-eligible after the lock but whose `sales_eligible_at` is backdated into the quarter (`markEligibleIfReady` uses delivery + 7 days when an RMA that was active at the end of the window resolves late) is added to the pool. Neither is covered by this rule; open question for the client (freeze a snapshot at lock, or flag late changes). |
| CR-R2e | Quarter report is READ-ONLY (`SET TRANSACTION READ ONLY` snapshot): nothing is written to wallet, ledger or orders, and nothing is paid. The module imports no wallet/commission/order code (static test). |
| CR-R3 | RMA approve takes an optional `refundAmount` (decimal string/number, at most 2 decimals, > 0, at most the part of `orders.total` not yet refunded by earlier COMPLETED RMAs; default = that remaining amount), stored in `rma_requests.refund_amount` (TWD). **C1-3 (client E4): the seller of the shop may choose it too** (both `/rma/:id/approve` and `/admin/rma/:id/approve`); the Phase A staff-only gate is gone because the reversal is now proportional (CR-C1-1). A refund covering the whole order (with earlier ones): order REFUNDED, sales eligibility cleared (the period is remembered in `orders.sales_eligible_before_refund_at`). A PARTIAL refund: when the RMA completes the order goes back to DELIVERED (history row), stays sales-eligible, is NOT REFUNDED; commissions are reduced in proportion (CR-C1-1); the dividend sales base subtracts it. A partial completion never touches `sales_eligible_at`. Invalid amount: 400 `RMA_REFUND_AMOUNT_INVALID`. |


### C1 (client answers 2, 2026-11-19)

| ID | Rule |
|---|---|
| CR-C1-1 | **Refund reverses commission of every type, in proportion.** After a refund completes (full or partial) every active commission row that included the order is brought to the cumulative refunded share: `f = share x min(C, T) / T` (C = completed refunds of the order in cents, T = `orders.total` in cents, a full refund = 100%). TWD target `floor(gross x f)`, points target `floor(credited_points x (gross x f - TWD cut while held) / (gross - total cut while held))`, both single BigInt floors on the CUMULATIVE value (never a sum of per-step floors), so any sequence of partials reverses at most the credited amount and the remainder is carried by the next step. Points debited are the EXACT credited points (wallet tx amount), capped at what was credited, from the beneficiary's available balance only: a shortfall FAILS CLOSED (no partial debit, never negative, row parked with `meta.reversalPending`, admins notified once, retried hourly). PENDING (held) rows are reduced / voided in TWD instead of debited and a later flush credits the reduced amount; CREDITED rows keep `payout_amount` = the not yet refunded TWD so reports add up. Idempotent: state based (`meta.refund.byOrder[orderId]`, row lock, unique step key), a duplicate approve / confirm / force-complete or a late event finds nothing to do. Audit `commission.reversal` per step. Shares: **REFERRAL** = 1 (the order's own row, `source_order_id`); **TEAM** = order subtotal / row `base_amount` (the leaf's monthly personal PV) for rows with `branch_root_user_id` = the buyer and `period_year_month` = the Asia/Taipei month of the order's `sales_eligible_at`; **GLOBAL** = order subtotal / `meta.gmv` (fund GMV) for every recipient row of the order's quarter. Pooled rows (TEAM/GLOBAL) are never voided by one order, only reduced. Rounding: every (row, order) pair floors once on its own cumulative value, so a pooled row is under-reversed by less than 0.01 point (and 0.01 TWD) per order, never over-reversed (decision: no remainder is carried across orders). "Counted the order" is a LOOKUP, not an inference from clocks: the monthly TEAM job stores the order set its personal PV was computed from, the quarterly GLOBAL job the set its GMV counted (same REPEATABLE READ snapshot), in `commission_base_orders` under a run id that every row of that run carries in `meta.baseRunId`; the counted subtotal is the share numerator and a run that did not count the order is never touched (a refund racing the base read is decided by membership and by the refunded state at reversal time). Rows without a run id (base not stored) fall back to comparing `meta.baseAt` / `created_at` with the refund time. The snapshot is bookkeeping only: no commission formula reads it (the quarterly GMV equals the sum of its stored cents). It is stored all-or-nothing, append-only (no UPDATE/DELETE/TRUNCATE), only while a tier of the quarter is still unsettled, and a failure to store it is logged and audited (`commission.base_snapshot.failed`) while that period falls back to the clock comparison. Sweep: orders are tried least recently first (`orders.commission_refund_attempt_at`), so permanently parked orders rotate and cannot starve others; every commission row created for an order (REFERRAL) or covering refunded orders (TEAM / GLOBAL) re-queues those orders, so the sweep alone is enough (the inline hook is only a fast path). A row created after the order was FULLY refunded (the period jobs skip REFUNDED orders) or before it became eligible never included it and is not touched; a PARTIAL refund before the job is not netted by the job, so it applies. The admin approve route (`/admin/rma/:id/approve`) accepts `refundAmount` from ADMIN / SUPER_ADMIN only (CS / WAREHOUSE get `RMA_REFUND_AMOUNT_INVALID`); the seller route accepts it for the seller's own shop. The monthly / quarterly jobs and every commission formula are unchanged (INV1). Orders fully refunded before migration 1724790000000 have no remembered period: their TEAM/GLOBAL rows are not touched (REFERRAL is, as before). Triggers: event after commit, right after a referral credit, hourly sweep; when a TEAM / GLOBAL row is created (by the unchanged period jobs, which run after a partial refund that completed inside the 7-day window) the applied marker of the refunded orders it may cover is reset so the next sweep (within an hour) reduces it. Admin may add commission back by hand with the existing admin wallet adjust (no new code). |
| BUG-020 | **GLOBAL after a refund is split evenly again** (2026-12-13, replaces the GLOBAL share of CR-C1-1 for rows with a stored run). For each fund the quarter fund is worked out again on the net GMV of the run (`floor_cent(net GMV x fund %)`) and every member of the fund keeps `floor(net fund / members)` whole TWD; what was paid above that is taken back. Members of one fund therefore always keep the same amount, whatever their ids. If the stored rate does not give back the paid fund (rate changed between two attempts of the quarter), the same part of the paid fund is used instead. TEAM is unchanged (Q-07). |
| CR-C1-2 | RMA window: a return can be requested only while `now <= delivered_at + 7 days` (UTC; `RMA_WINDOW_DAYS`, same 7 days as the sales-eligibility hold); after that creation is rejected (`RmaWindowExpiredException`). Unchanged by C1 (already enforced). No `rmaWindowDays` setting (it would desync from the eligibility hold) and no admin-created-RMA route: both are open questions. Admins can still approve existing RMAs. |
| CR-C1-4 | Buyer-facing refund texts (approved, refund pending, refund sent, dispute resolved for the buyer, refund completed incl. partial) show the amount in the order's display currency using the order's locked fx (`formatRefundAmount`: a full refund = stored `display_total`, a partial one = TWD x `fx_rate` rounded to 2 dp), TWD for orders without a snapshot. Records stay TWD. Each text rounds its own amount to 2 decimals, so the display amounts of several partial refunds can differ from the display total by a cent or two (texts only; the stored TWD amounts are exact). |
| CR-C1-6 | `maxSlotsPerAccount` defaults to 100 (a SUPER_ADMIN may change it; an explicitly stored null = no cap); `maxTotalSlots` stays null. Caps bind NEW writes only, existing allocations are never rewritten. Slot expiry stays admin-set per allocation. |
| CR-C1-7 | The daily stale-bill reminder is also sent by email to the shop owner (template `ORDER_STALE_BILL_REMINDER`: order code + link `FRONTEND_URL/seller/orders` only). One email per order per day (same atomic claim as the in-app reminder); no address = no email; a mail failure is logged and never blocks the job. |
| CR-C1-8 | Settings `taxEnabled` (bool, default false; a LOCKED quarter uses the values in force at its lock instant, read from the settings history) and `taxRatePercent` (0..100, 2 decimals, default 0). Off = unchanged. On: the dividend sales base excludes tax assuming TAX-INCLUSIVE prices, per order: `base = floor(base_before_tax x 10000 / (10000 + rate_bps))` where `base_before_tax = total - shipping - completed partial refunds` (never below 0). Only the dividend report uses it (`tax {applied, rateBps, ratePercent}` and `totals.salesBaseBeforeTaxCents / taxExcludedCents` are returned); no commission formula changes. Assumption to confirm with the client: prices are tax-inclusive and the rate is flat. |
| CR-C1-9 | SUPER_ADMIN may correct `orders.paid_at` (`PATCH /admin/orders/:orderId/paid-at`, reason required, idempotent, audit `admin.order.paid_at.update`, append-only `order_paid_at_history`). Refused when the edit moves the order across a LOCKED dividend quarter (either the old or the new Asia/Taipei quarter locked): 409 `DIVIDEND_QUARTER_LOCKED`. The new date needs an explicit offset (Z or +hh:mm, else 400 `ORDER_PAID_AT_INVALID`), must not be in the future nor before the order was created; the order must already be paid. **It changes ONLY `paid_at`: `sales_eligible_at`, commissions, settlements, wallets and the dividend base are NOT recomputed (Q14, which date drives them after an edit, is unanswered).** |

Restore of a backup (Q18) stays an ops procedure: restore the previous night's backup (BACKUP_DAILY_ENABLED) into a scratch database first, verify, then follow the runbook in docs/deployment.md; nothing in C1 changes it.

## CR C2: refund tracking and accounting export

| Rule | Text |
|---|---|
| CR-C2-1 | One `refund_cases` row per refund owed: from a staff cancel of a paid order (beside `order_refund_obligations`, same transaction; MOCK-payment orders get none) and from an RMA when its refund becomes owed (REFUND_PENDING; at approval the return can still be rejected). Amount in integer cents (full order total, or the RMA's possibly partial `refund_amount`), `is_partial` = below the order total, display amount at the order's locked fx on integer math. States OPEN -> SELLER_MARKED_PAID -> BUYER_CONFIRMED (-> CLOSED at once: AUTO_CLOSE event); SELLER_MARKED_PAID -> BUYER_DISPUTED -> (seller marks again) SELLER_MARKED_PAID. Only the shop OWNER marks paid, only the buyer confirms / disputes, a non-party gets 404. ADMIN / SUPER_ADMIN may override any status with a mandatory reason (event ADMIN_OVERRIDE, `on_behalf_of` SELLER / BUYER). Every change runs on a pessimistic reload, is idempotent, appends one immutable event (who, role, when, from, to, amount, note) and one audit row (`order.refund_case.*`); the database rejects a status without its event, any UPDATE / DELETE / TRUNCATE of events, deletes of cases and changes to their identity / amount columns. No wallet or commission is touched by a case. |
| CR-C2-1b | RMA cases: the RMA workflow stays the money truth. RMA REFUND_SENT / COMPLETED mirror into the case in the same transaction; case mark-paid, buyer confirm and override-to-confirmed run through RmaService (markRefundSent, confirmCompleted, forceComplete), so order status and commission clawback (C1, fired after COMPLETED) never change timing. A dispute is case-only. A case the RMA completed cannot be reopened. |
| CR-C2-2 | Setting `refundOverdueDays` (int 1..3650, null = off). `ageDays` = whole days since the case opened (until closed); `overdue` = not CLOSED and open for at least that many days. Notifications: seller when a cancel case opens, buyer when a cancel case is marked paid, platform admins on any dispute (the RMA flow already notifies its own parties). |
| CR-C2-4 | Accounting CSV exports (refund cases + events, commission ledger movements, wallet transactions). One WHERE builder per export feeds rows, TOTAL lines and the summary; everything runs in one REPEATABLE READ snapshot and totals are SQL sums of bigint cents. A partially reversed commission row is exported at its gross as CREDIT plus a negative REVERSAL row. Text cells starting with = + - @ TAB CR (after optional whitespace) get a leading apostrophe; plain numbers are exempt. No bank data in any case view or export; PII = buyer / beneficiary name and email and the shop name. |


## CR C3a: country regions

| Rule | Text |
|---|---|
| CR-C3-1 | Four regions (TW, VN, MY, SG) in table `regions` (code, name, iana_tz, enabled). `RegionClock` gives the local day / month / quarter and quarter cut-off of a region; the four launch regions use a FIXED offset (TW +08:00 = the signed GMT+8, VN +07:00, MY and SG +08:00), not tz-database history, a region added later by inserting a row follows its IANA zone; `settlement-time.ts` and `taipei-date.ts` are the TW view of it with unchanged results (tested against a frozen copy of the old helpers). Cron times, SQL `Asia/Taipei` and the fund / dividend / commission formulas are NOT changed in C3a. An order at 2026-09-30 23:30 Vietnam time is in Q3 for VN and in Q4 for TW. |
| CR-C3-2 | `users.region_code` is the region the user has chosen now (default TW), changeable any time through `PATCH /users/me/region` (audited). `orders.region_code` is stamped at checkout (request `regionCode`, else the buyer's region; must exist and be enabled) and never changes (database trigger); changing the user's region changes no existing order. The end-of-quarter rank snapshot records the user's region at capture (written only, not used to split funds yet). |
| CR-C3-3 | Accounting exports carry `region` (region of the order, empty when none) and accept a `region` filter; days still split at Taipei midnight; totals and summaries use the same filter. |

## CR C4: sub-accounts

| Rule | Text |
|---|---|
| CR-C4-1 | A sub-account is an ordinary account (BUYER at the start, own email and password, own wallet, own 100 dividend slots). It is created by an ADMIN / SUPER_ADMIN for any account, by the owner for himself, or through a one-time 7-day invite link of the owner. Every creation is one transaction and is audited. An account the OWNER creates names an e-mail whose holder has not proved control, so it starts PENDING_ACTIVATION (no login, orders, commission, rank, points or slots; it still holds one of the owner's 100 slots) until the holder claims it with the e-mailed code and picks a password, declines it, or 7 days pass (slot and e-mail freed). The owner can withdraw a reservation himself (mistyped e-mail); after a decline the same owner cannot reserve that address again for 7 days; a registration with that e-mail always discards the reservation and creates a normal account (no silent placement in the owner's tree); lock / unlock of a reservation is refused (an admin discards it). Admin-created accounts (reason audited) and invite registrations (the OTP proves the mailbox) are ACTIVE at once. A per-actor budget (default 30 creations per hour) limits abuse; there is no cap on the size of a whole tree (needs client confirmation). |
| CR-C4-2 | At most 100 live sub-accounts per account (`maxSubAccountsPerAccount`), counted per account: a sub-account has its own 100. The counter is changed only by conditional UPDATEs under the owner row lock, so 160 simultaneous requests give exactly 100 successes. Deleting a sub-account (admin / staff delete, DSAR) gives the slot back in the same transaction; deleting an owner that still has live sub-accounts is refused (409). Nesting depth is at most 20. |
| CR-C4-3 | A sub-account counts as referred by its owner and sits under it in the rank tree (`referrer_id` = `parent_account_id`, closure rows written in the creation transaction), so REFERRAL / TEAM / GLOBAL commission and ranks follow the tree with NO formula or rate change. An order of a sub-account pays the owner REFERRAL like any referral (owner needs SELLER and the joining order >= 2000 TWD); the ledger row is marked `selfDealing`, a wash-trading flag `SUB_ACCOUNT_REFERRAL` is raised and the commission export has a `self_dealing` column: warning only, never a block. |
| CR-C4-4 | The 100-slot dividend cap is per account (root or sub-account alike, no roll-up to the root) and independent of the 100 sub-accounts cap; granting slots to sub-accounts is not blocked. |
| CR-C4-5 | The owner of a sub-account never changes (database trigger, admin referrer change answers 409); reparenting an owner moves its sub-accounts with it. Region is not inherited. Locking an owner does not lock its sub-accounts. |

## CR C5: automatic dividend credit

| Rule | Text |
|---|---|
| CR-C5-1 | Two settings arm it: `dividendAutoCreditEnabled` (default off) AND `dividendAutoCreditFromQuarter` (YYYYQ code, default empty). Switch off = nothing is written (no table, wallet transaction, audit row, fx read, notification). Switch on with the first quarter empty = nothing is settled (cron does nothing and writes nothing, the run route answers 409 `DIVIDEND_AUTO_CREDIT_FROM_REQUIRED`). A quarter before the first quarter is never settled (409 `DIVIDEND_QUARTER_BEFORE_START`): the client said (Q17) that quarters may already have been paid by hand. A COMPLETED or FAILED settlement is never changed or deleted when the setting changes later. |
| CR-C5-2 | Only a LOCKED quarter is settled. The report is frozen ONCE (first run after the lock) in `dividend_settlements` / `dividend_settlement_items`: pool, remainder and amounts in bigint TWD cents, the fx rate and point peg captured at that moment, points derived once. Later refunds, orders, slot or rate changes never change what is paid (no clawback, Q17). |
| CR-C5-3 | Each account is paid in its own transaction (claim the PENDING item, credit the wallet through the ledger with reason DIVIDEND, record the wallet transaction), so a crash pays nothing twice and skips nobody. Deleted, pending-activation and wallet-less accounts are skipped (SKIPPED_NO_WALLET, reason recorded) and their share stays with the company; LOCKED accounts are paid. |
| CR-C5-4 | sum(items) + remainder = pool, in BigInt cents, is verified before the first credit and before COMPLETED (also enforced by a database trigger). A mismatch makes the settlement FAILED (terminal, admins alerted). The remainder after flooring to whole TWD is the report's "difference income" line. Hold of 7 days does not apply (eligibility already includes it). The GLOBAL fund, commission formulas and rates are untouched (Q1 unanswered). |
