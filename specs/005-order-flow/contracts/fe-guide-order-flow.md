# 005 — Order Flow · Frontend Integration Guide

> **Base URL:** `http://localhost:3000/api/v1`  
> **Auth:** Cookie JWT — `credentials: 'include'`  
> **Implement branch:** `feat/006-order-flow`  
> **Flows:** place order · shipping · cancel · RMA

---

## Decisions (MVP — locked)

| Topic | Decision |
|-------|----------|
| Cart | **No BE cart** — FE gửi `items[]` lúc checkout |
| Multi-shop | **Forbidden** — mọi `variantId` phải cùng 1 `shopId` |
| Own shop | **Seller không mua shop mình** (`owner_id` hoặc `user.shopId`) |
| Currency | **USD** (order + settlement + shippingFee stub) |
| Shipping fee | **Stub** flat fee USD (vd. `5.00`) |
| Payment | **Stub:** `COD` → `PENDING`; `MOCK` → `PAID` |
| RMA refund | Approve → order `REFUND_APPROVED` — **không** gọi payment gateway; KT chuyển ngoài |
| RMA evidence | **Optional** multipart upload max **5** ảnh (giống product gallery) |
| Cancel window | Chỉ `PENDING` \| `PAID` \| `CONFIRMED` \| `PACKED` |
| Stock | Checkout: `available → reserved`; cancel/expire: hoàn lại; `DELIVERED`: trừ dứt `reserved` |
| Restock after RMA | Seller tạo phiếu **004** (`IN` / `ADJUST_IN`) — không auto |
| SellerSettlement | Bút toán chờ đối soát / payout khi `DELIVERED` (chưa chi tiền) |

---

## Table of Contents

1. [Status model](#1-status-model)
2. [Checkout (Flow 01)](#2-checkout-flow-01)
3. [List / detail](#3-list--detail)
4. [Shipping progress (Flow 02)](#4-shipping-progress-flow-02)
5. [Cancel (Flow 03)](#5-cancel-flow-03)
6. [RMA (Flow 04–05)](#6-rma-flow-04-05)
7. [Admin](#7-admin)
8. [TypeScript types](#8-typescript-types)
9. [Error codes](#9-error-codes)
10. [FE checklist](#10-fe-checklist)

---

## 1. Status model

```
PENDING → PAID → CONFIRMED → PACKED → SHIPPED → DELIVERED
  └──────── cancel (before SHIPPED) ──────────► CANCELLED

DELIVERED → (RMA approve) → REFUND_APPROVED → (later/007) REFUNDED
```

| Status | Ai set | Ghi chú FE |
|--------|--------|------------|
| `PENDING` | Checkout `COD` | Hiện “chờ thanh toán”; cron hủy sau **30 ngày** |
| `PAID` | Checkout `MOCK` | |
| `CONFIRMED` / `PACKED` / `SHIPPED` | Seller/NV | `PATCH …/status` |
| `DELIVERED` | Seller/NV | Mốc **7 ngày** mở RMA |
| `CANCELLED` | Buyer/Seller/Admin | Stock hoàn reserved |
| `REFUND_APPROVED` | Admin/KT | UI: “đã duyệt hoàn — chờ KT chuyển khoản” |

---

## 2. Checkout (Flow 01)

```
POST /orders/checkout
```

**Permission:** `CREATE_ORDER` (BUYER)

```json
{
  "items": [
    { "variantId": "uuid", "quantity": 2 }
  ],
  "shippingAddress": {
    "fullName": "Nguyen Van A",
    "phone": "0901234567",
    "line1": "123 Nguyen Hue",
    "city": "HCM",
    "district": "Q1",
    "country": "VN"
  },
  "paymentMethod": "MOCK",
  "note": "Giao giờ hành chính"
}
```

**BE làm:**

1. Resolve variants → assert **cùng một shop**  
2. `ShippingQuote` stub → `shippingFee`  
3. TX: `SELECT FOR UPDATE` → check `availableStock` → reserve  
4. Tạo order + items (snapshot `sku`, `title`, `unitPrice = sellingPrice`)  
5. `COD` → `PENDING`; `MOCK` → `PAID`

**Response `201` (shape):**

```json
{
  "message": "Order placed successfully",
  "data": {
    "id": "order-uuid",
    "code": "ORD-20260722-0001",
    "status": "PAID",
    "shopId": "shop-uuid",
    "subtotal": 59.98,
    "shippingFee": 5.00,
    "total": 64.98,
    "currency": "USD",
    "paymentMethod": "MOCK",
    "items": [
      {
        "variantId": "…",
        "sku": "MOUSE-001",
        "titleSnapshot": "Wireless Mouse Pro",
        "unitPrice": 29.99,
        "quantity": 2,
        "lineTotal": 59.98
      }
    ],
    "createdAt": "…"
  }
}
```

> Tiền tệ: **`currency: "USD"`** mặc định. `shippingFee` stub cùng đơn vị USD.

**Errors:**

| HTTP | Code (dự kiến) | Khi nào |
|------|----------------|---------|
| 400 | `ORDER_MULTI_SHOP` | Items nhiều shop |
| 403 | `ORDER_OWN_SHOP_FORBIDDEN` | Buyer là owner / staff (`shopId`) của shop đó |
| 400 | `INSUFFICIENT_STOCK` | Không đủ `availableStock` |
| 404 | `VARIANT_NOT_FOUND` | SKU không tồn tại |

---

## 3. List / detail

```
GET /orders?status=&page=&pageSize=
GET /orders/:orderId
```

- **Buyer:** chỉ đơn của mình  
- **Seller / WAREHOUSE / CS:** đơn của shop (qua owner hoặc `user.shopId`)

---

## 4. Shipping progress (Flow 02)

```
PATCH /orders/:orderId/status
{ "status": "CONFIRMED" | "PACKED" | "SHIPPED" | "DELIVERED", "note?": "…" }
```

**Permission:** `UPDATE_ORDER`

| Target | Side effect |
|--------|-------------|
| `CONFIRMED` / `PACKED` / `SHIPPED` | Đổi status + history |
| `DELIVERED` | Trừ dứt `reservedStock`; tạo **SellerSettlement** (`PENDING_RECONCILE`, amount ≈ subtotal USD); set `deliveredAt` |

**SellerSettlement (hiểu nhanh):** sổ “shop được bao nhiêu từ đơn này — chưa chi trả”. Không cộng ví ngay; module 007 dùng để đối soát / payout.

Chỉ cho phép **tiến tới** đúng transition (không nhảy cóc — matrix cứng trên BE).

---

## 5. Cancel (Flow 03)

```
POST /orders/:orderId/cancel
{ "reason": "Đổi ý" }
```

**Permission:** `CANCEL_ORDER`

| Actor | Hành vi |
|-------|---------|
| Buyer | Hủy đơn của mình (trong cửa sổ status) |
| Seller | Hủy đơn shop |
| Admin | `POST /admin/orders/:orderId/cancel` — không cần duyệt thêm |

BE: status `CANCELLED` + `reserved → available`.  
**Không** auto hoàn tiền qua gateway.

---

## 6. RMA (Flow 04–05)

### Buyer tạo

```
POST /orders/:orderId/rma
```

```json
{
  "reason": "Sản phẩm lỗi",
  "bankInfo": {
    "bankName": "VCB",
    "accountNumber": "0123456789",
    "accountName": "NGUYEN VAN A"
  }
}
```

Điều kiện: order `DELIVERED` và ≤ **7 ngày** kể từ `deliveredAt`.  
→ RMA `PENDING`, `evidenceUrls: []`; notify Seller + CS.

### Evidence ảnh (optional — giống product)

```
POST /rma/:rmaId/evidence
Content-Type: multipart/form-data
field: images  (max 5 files)
```

- Chỉ buyer chủ RMA, chỉ khi RMA còn `PENDING`
- WebP → MinIO; append URL vào `evidenceUrls` (tổng ≤ 5)
- Xóa: `DELETE /rma/:rmaId/evidence` `{ "urls": ["…"] }`

Không bắt buộc upload — admin vẫn duyệt được RMA không ảnh.

### Admin / Accountant

```
GET  /admin/rma?status=PENDING
POST /admin/rma/:rmaId/approve   { "note?": "…" }
POST /admin/rma/:rmaId/reject    { "note": "…" }
```

- **Approve:** RMA `APPROVED`, order `REFUND_APPROVED` — KT hoàn **ngoài** hệ thống theo `bankInfo`  
- **Reject:** RMA `REJECTED`  
- Seller nhập lại kho bằng **inventory slip** (004)

---

## 7. Admin

| UI | Method | Path |
|----|--------|------|
| Orders inbox | `GET` | `/admin/orders?status&shopId&page&pageSize` |
| Force cancel | `POST` | `/admin/orders/:orderId/cancel` |
| RMA inbox | `GET` | `/admin/rma?status=` |
| Approve / reject RMA | `POST` | `/admin/rma/:id/approve\|reject` |

---

## 8. TypeScript types

```ts
type OrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'CONFIRMED'
  | 'PACKED'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REFUND_APPROVED'
  | 'REFUNDED';

type PaymentMethod = 'COD' | 'MOCK';

type RmaStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'CLOSED';

interface CheckoutRequest {
  items: { variantId: string; quantity: number }[];
  shippingAddress: {
    fullName: string;
    phone: string;
    line1: string;
    line2?: string;
    city: string;
    district?: string;
    postalCode?: string;
    country?: string;
  };
  paymentMethod: PaymentMethod;
  note?: string;
}

interface OrderItemView {
  id: string;
  variantId: string;
  productId: string;
  sku: string;
  titleSnapshot: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}

interface OrderView {
  id: string;
  code: string;
  buyerId: string;
  shopId: string;
  status: OrderStatus;
  subtotal: number;
  shippingFee: number;
  total: number;
  currency: 'USD';
  paymentMethod: PaymentMethod;
  shippingAddress: CheckoutRequest['shippingAddress'];
  items: OrderItemView[];
  cancelReason: string | null;
  paidAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RmaView {
  id: string;
  orderId: string;
  status: RmaStatus;
  reason: string;
  evidenceUrls: string[]; // filled via multipart upload, max 5, optional
  bankInfo: {
    bankName: string;
    accountNumber: string;
    accountName: string;
  };
  reviewNote: string | null;
  decidedAt: string | null;
  createdAt: string;
}
```

---

## 9. Error codes (dự kiến)

| Code | HTTP | Meaning |
|------|------|---------|
| `ORDER_MULTI_SHOP` | 400 | Checkout nhiều shop |
| `ORDER_OWN_SHOP_FORBIDDEN` | 403 | Mua hàng shop của chính mình |
| `INSUFFICIENT_STOCK` | 400 | Không đủ tồn available |
| `ORDER_NOT_CANCELLABLE` | 400 | Đã ship/delivered hoặc status sai |
| `ORDER_INVALID_TRANSITION` | 400 | PATCH status nhảy cóc |
| `RMA_WINDOW_EXPIRED` | 400 | > 7 ngày sau DELIVERED |
| `RMA_NOT_ALLOWED` | 400 | Order chưa DELIVERED |
| `RMA_ALREADY_EXISTS` | 409 | Đã có RMA active |
| `ORDER_NOT_FOUND` | 404 | |
| `RMA_NOT_FOUND` | 404 | |

---

## 10. FE checklist

- [ ] Checkout: validate 1 shop trước khi gọi API (UX); vẫn handle `ORDER_MULTI_SHOP` / `ORDER_OWN_SHOP_FORBIDDEN`
- [ ] Chọn `COD` vs `MOCK` (dev); currency hiển thị **USD**
- [ ] Buyer order list + detail + cancel button theo status
- [ ] Seller: pipeline CONFIRMED → … → DELIVERED
- [ ] Sau DELIVERED: nút RMA nếu còn ≤ 7 ngày
- [ ] RMA: tạo JSON (reason + bank) → optional upload max 5 ảnh multipart
- [ ] Admin: cancel + RMA inbox approve/reject
- [ ] Copy UI khi `REFUND_APPROVED`: “Chờ kế toán hoàn tiền ngoài hệ thống”
- [ ] Restock: deep-link tạo phiếu kho 004, không expect BE tự cộng stock

---

## Related specs

- Flowcharts: `specs/005-order-flow/flow-0*.png`
- Entities: `specs/005-order-flow/entity-reference.md`
- OpenAPI: `specs/005-order-flow/contracts/order-api.yaml`
- Inventory restock: `specs/004-warehouse-inventory`
