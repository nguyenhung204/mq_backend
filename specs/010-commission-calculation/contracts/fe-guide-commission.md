# 010 — Commission Calculation · Frontend Integration Guide

> **Base URL:** `http://localhost:3000/api/v1`  
> **Auth:** Cookie JWT — `credentials: 'include'`  
> **Implement branch:** `feat/012-commission-calculation` (stack trên `feat/011-mlm-wallet`)  
> **Flows:** referral realtime · team differential · loyalty · global funds · admin rank

---

## Decisions (MVP — locked)

| Topic | Decision |
|-------|----------|
| Referral trigger | Đơn `DELIVERED` và **`subtotal >= 2000` USD** → F1 upline (PNG). **Không** bắt buộc `isEnrollmentPackage` |
| Referral receiver | Chỉ **F1** (`buyer.referrerId`) — F2 = 0 |
| Referral % | Theo rank **referrer**; cap **10%** từ cấp 6–10 |
| Team bonus | Differential “ăn chênh lệch”; **không** gồm tự mua; cron cuối tháng |
| Loyalty | Tổng mua cá nhân tháng (mọi SKU DELIVERED) ≥ **2000 USD** × 12 tháng → **28000 USD** |
| Global | Quỹ **2% GMV** theo tier rank ≥5 / ≥6 / ≥7 / ≥10; stack; empty → công ty giữ |
| Rank upgrade | **Admin set tay** (`CONFIG_MLM`) — chưa auto-rank |
| DELIVERED | Commission lỗi **không** rollback status đơn |
| HTTP Idempotency-Key | **Không** trên API FE (`GET /mlm/commissions`, admin rank). Idempotency là **phía BE ledger** (xem dưới). |

---

## Idempotency (010 — FE cần biết)

### API FE gọi

| API | Header `Idempotency-Key`? |
|-----|---------------------------|
| `GET /mlm/commissions` | Không (read) |
| `GET /admin/mlm/ranks` | Không (read) |
| `PATCH /admin/mlm/users/:id/rank` | Không — set rank; gọi lại cùng rank = no-op thực tế, khác rank thì đổi lại |

FE **không** cần gửi `Idempotency-Key` cho module commission.

### BE nội bộ (không phải header FE)

Credit ví qua `commission_ledger.idempotency_key` **unique** — chống double credit khi listener/cron chạy lại:

| Key pattern | Khi nào |
|-------------|---------|
| `REFERRAL:{orderId}` | Order `DELIVERED` với `subtotal >= 2000` |
| `TEAM:{yyyy-mm}:{userId}:{f1BranchId}` | Cron team |
| `LOYALTY:{yyyy-mm}:{userId}` | Cron loyalty |
| `GLOBAL:{yyyy-mm}:{tier}:{userId}` | Cron global fund |

→ FE chỉ cần biết: refresh wallet/commissions sau DELIVERED là đủ; không tự “retry credit”.

---

## Table of Contents

1. [Roles & permissions](#1-roles--permissions)
2. [Rank table (UI copy)](#2-rank-table-ui-copy)
3. [Commission history API](#3-commission-history-api)
4. [Admin rank](#4-admin-rank)
5. [Khi nào số dư ví đổi](#5-khi-nào-số-dư-ví-đổi)
6. [TypeScript types](#6-typescript-types)
7. [Error codes](#7-error-codes)
8. [Seed / smoke](#8-seed--smoke)
9. [FE checklist](#9-fe-checklist)

---

## 1. Roles & permissions

| Permission | Buyer/Seller | Accountant | Admin | Super Admin |
|------------|--------------|------------|-------|-------------|
| `VIEW_MLM_COMSN` | SELF | ALL* | ALL* | ALL |
| `CONFIG_MLM` | — | APPROVE* | — | ALL |

\* API list commissions hiện **SELF** (`GET /mlm/commissions` = ví/commission của chính user). Admin rank: SA (+ matrix Accountant APPROVE — dùng `PATCH` khi có quyền).

### UI gate

| Màn | Role |
|-----|------|
| Lịch sử thưởng / filter type | Buyer / Seller |
| Set rank user | Super Admin (`CONFIG_MLM`) |
| Xem bảng % rank | Super Admin `GET /admin/mlm/ranks` |

---

## 2. Rank table (UI copy)

| Rank | Nhãn gợi ý | Team % | Referral % | Global tier |
|------|------------|--------|------------|-------------|
| 1 | Phân phối | 0 | 5 | — |
| 2 | (gap) | 0 | 5 | — |
| 3 | Đại lý | 2 | 7 | — |
| 4 | (gap) | 4 | 8 | — |
| 5 | Giám đốc | 6 | 9 | ≥5 |
| 6 | Chủ tịch | 8 | **10** | ≥6 |
| 7 | Crown | 10 | **10** | ≥7 |
| 8 | Crown 1★ | 11 | **10** | ≥7 |
| 9 | Crown 2★ | 12 | **10** | ≥7 |
| 10 | Crown 3★ | **13** | **10** | ≥10 |

- **Referral** cap 10% từ rank 6+ (không lấy team %).
- **Team** differential có thể tới 13% ở rank 10.

`GET /admin/mlm/ranks` trả source-of-truth từ DB (`teamPercent` / `referralPercent` dạng `"5.0000"` = 5%).

---

## 3. Commission history API

### `GET /mlm/commissions` · `VIEW_MLM_COMSN`

Query: `page`, `pageSize`, `type?` = `REFERRAL|TEAM|GLOBAL|LOYALTY`

Item (enrich):

| Field | Note |
|-------|------|
| `type` | Loại thưởng |
| `beneficiaryUserId` | Người nhận |
| `beneficiaryRank` | Snapshot rank lúc tính |
| `beneficiaryName` / `beneficiaryEmail` | Enrich từ profile |
| `payoutAmount` | Số credit ví |
| `baseAmount` / `ratePercent` | Cơ sở + % |
| `status` | `PENDING` · `CREDITED` · `VOID` |
| `periodYearMonth` | `2026-07` cho team/global/loyalty; null nếu referral |
| `sourceOrderId` | Referral |
| `idempotencyKey` | Debug / idempotent |
| `creditedAt` | Khi đã vào ví |

UI: tab theo `type`; badge status; link order nếu có `sourceOrderId`.

---

## 4. Admin rank

### `GET /admin/mlm/ranks` · `CONFIG_MLM`

Danh sách 10 rank config (seed on boot).

### `PATCH /admin/mlm/users/:userId/rank` · `CONFIG_MLM`

```json
{ "rank": 5 }
```

Response:

```json
{
  "userId": "…",
  "email": "…",
  "fullName": "…",
  "mlmRank": 5,
  "rankName": "Giám đốc"
}
```

Sai rank → `MLM_RANK_INVALID`.

---

## 5. Khi nào số dư ví đổi

| Trụ | Trigger | Wallet `reason` | FE cần poll? |
|-----|---------|-----------------|--------------|
| Referral | Order → `DELIVERED` + `subtotal >= 2000` | `REFERRAL` | Optional refresh wallet/commissions sau khi buyer nhận hàng |
| Team | Cron `0 2 1 * *` UTC (tháng trước) | `TEAM` | Không realtime |
| Loyalty | Cùng cron; đủ 12 tháng ≥ 2000 USD | `LOYALTY` | Không realtime |
| Global | Cùng cron; chia quỹ 2% GMV | `GLOBAL` | Không realtime |

Smoke: bất kỳ đơn DELIVERED `subtotal >= 2000` của buyer có `referrerId`. Field `isEnrollmentPackage` **không** dùng cho referral.

---

## 6. TypeScript types

```ts
type CommissionType = "REFERRAL" | "TEAM" | "GLOBAL" | "LOYALTY";

type CommissionLedgerStatus = "PENDING" | "CREDITED" | "VOID";

type CommissionRow = {
  id: string;
  type: CommissionType;
  beneficiaryUserId: string;
  beneficiaryRank: number;
  beneficiaryName?: string | null;
  beneficiaryEmail?: string | null;
  sourceOrderId: string | null;
  periodYearMonth: string | null;
  baseAmount: string;
  ratePercent: string;
  payoutAmount: string;
  status: CommissionLedgerStatus;
  creditedAt: string | null;
  createdAt: string;
};

type MlmRankConfig = {
  rank: number;
  name: string;
  teamPercent: string;
  referralPercent: string;
  globalFundTier: number | null;
  isActive: boolean;
};
```

---

## 7. Error codes

| Code | Khi nào |
|------|---------|
| `MLM_RANK_INVALID` | Rank ngoài 1–10 / inactive |
| `COMMISSION_ALREADY_CREDITED` | Race idempotency (hiếm; FE ignore) |

Referral fail phía BE chỉ audit — **không** trả lỗi cho API đổi status order.

---

## 8. Seed / smoke

1. Login `mlm-root@example.com` / `Seed123456!`
2. `GET /mlm/commissions` (có thể trống trước khi có đơn DELIVERED ≥ 2000)
3. SA: `GET /admin/mlm/ranks` · `PATCH /admin/mlm/users/:id/rank`
4. Buyer có `referrerId` checkout đơn `subtotal >= 2000` → ship → `DELIVERED` → referrer có dòng `REFERRAL` + `availableBalance` tăng

Loyalty / team / global: chạy job tháng (BE cron) — FE chỉ đọc lịch sử + wallet.

### Demo / ops: chạy job tay

```http
GET  /admin/mlm/commissions/monthly-overview?monthsBack=12
POST /admin/mlm/commissions/run-monthly
Permission: CONFIG_MLM (Super Admin)
Body (optional): { "yearMonth": "2026-06" }   // mặc định = tháng UTC trước
```

**Overview** trả từng tháng có đơn `DELIVERED`:

| Field | Ý nghĩa |
|-------|---------|
| `yearMonth` | `yyyy-mm` (UTC) |
| `gmv` | Tổng `subtotal` đơn giao trong tháng |
| `deliveredOrderCount` | Số đơn |
| `globalFund.poolPerTier` | Quỹ 2% GMV (mỗi tier dùng chung mức này, stack) |
| `globalFund.tiers[]` | Từng tier ≥5/≥6/≥7/≥10: `PAID` + `beneficiaries[]`, hoặc `COMPANY_KEPT` / `PENDING` |
| `globalFund.totalPaidToUsers` | Tổng đã trả user (mọi tier + unscoped) |
| `globalFund.totalCompanyKept` | Tổng công ty giữ (tier không có ai đủ rank) |
| `globalFund.unscopedPaid` | Credit GLOBAL không gắn tier (seed demo) |
| `credited.*` | Tổng TEAM/GLOBAL/LOYALTY đã credit |
| `suggestedAction` | `RUN` / `RE_RUN_IDEMPOTENT` / `NO_VOLUME` |

Response run-monthly: `{ yearMonth }` sau khi job xong (đồng bộ). Idempotent theo ledger key — gọi lại cùng tháng không double-credit.

**UI demo TEAM / GLOBAL / LOYALTY**

1. `pnpm seed:demo` (có đơn DELIVERED tháng trước từ USER_CASE).
2. Login Super Admin → **Monthly overview** → chọn tháng `suggestedAction=RUN` (hoặc có `gmv > 0`).
3. **Run monthly commission** với `yearMonth` đó.
4. Login `ucase-b01-me@example.com` / `tuanhungvip12@gmail.com` / `tuanhung12.work@gmail.com` → filter `TEAM` \| `GLOBAL` \| `LOYALTY` + Wallet.

---


---


### Admin ops (CONFIG_MLM)

| Method | Path | Body |
|--------|------|------|
| PATCH | `/admin/mlm/users/:userId/rank` | `{ rank: 1..10 }` |
| PATCH | `/admin/mlm/users/:userId/referrer` | `{ referrerId: uuid | null }` — rebuild closure, chặn cycle |
| PATCH | `/admin/mlm/users/:userId/referral-rate` | `{ ratePercent: 0..10 | null }` — override % (cap 10); null = rank default |

Profile field: `referralRateOverride` (percent string hoặc null).

## 8b. In-app notifications & audit (010)

| Event | Ai nhận | Title |
|-------|---------|--------|
| Referral / Team / Global / Loyalty credit | Beneficiary | `* commission/bonus credited` |
| Admin set rank | User | MLM rank updated |

**Audit actions:** `commission.referral|team|global|loyalty.credit`, `admin.mlm.rank.set` (persist file khi mutating).

Idempotent replay (cùng `idempotencyKey`) **không** gửi notify lần 2.

FE: khi nhận toast commission → refresh `GET /mlm/commissions` + `GET /wallet`.

## 9. FE checklist

### Buyer / Seller

- [ ] Màn “Thưởng / Commissions” filter `type`
- [ ] Sau DELIVERED đơn ≥ 2000: refresh wallet + commissions (hoặc theo toast commission)
- [ ] Listen notifications commission / rank change
- [ ] Hiển thị rank hiện tại từ profile (`mlmRank`)
- [ ] Copy giải thích 4 trụ (referral realtime vs 3 trụ cron)

### Super Admin

- [ ] Bảng rank configs
- [ ] Form set rank user (ops MVP)
- [ ] Nút **Monthly overview** → `GET /admin/mlm/commissions/monthly-overview` rồi **Run monthly** theo `yearMonth`
- [ ] Không nhầm với finance `commissionPercent` trên finance config (default MLM khác bảng rank)

---

Entity / golden cases:  
`specs/010-commission-calculation/entity-reference.md`  
`specs/010-commission-calculation/golden/cases.json`  

Wallet / P2P / withdraw:  
`specs/009-mlm-wallet/contracts/fe-guide-mlm-wallet.md`
