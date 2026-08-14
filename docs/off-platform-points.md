# Tech notes — feature/off-platform-points

## Branches
- `mq_backend`: `feature/off-platform-points` (from `origin/main`)
- `mq-shop`: `feature/off-platform-points` (from `origin/main`)

## Merge policy
Khách OK sau UAT → PR merge `main`. Không OK → `checkout main`, bỏ nhánh.

## BE endpoints (mới)
| Method | Path |
|--------|------|
| POST | `/orders/:id/payment-proof` |
| POST | `/orders/:id/payment/confirm` |
| POST | `/orders/:id/payment/reject` |
| POST | `/admin/orders/:id/payment/force-paid` |
| PATCH | `/shops/me/bank-info` |
| GET | `/shops/:shopId/payment-profile` |
| POST | `/admin/commission/periods/:yearMonth/mark-paid` |
| POST | `/admin/finance/shops/:shopId/fee-periods/:yearMonth/mark-collected` |

## Migration
`1723400000000-OffPlatformPayment.ts` — order payment proof columns + period mark tables (xem file).

## Points
`points = round((commissionTwd * rateTwdToUsd) / 0.99999, decimalPlaces)`  
Wallet credit dùng số điểm; meta lưu TWD gốc + FX.

## Seller payout
`approve` **không** `walletLedger.credit` — chỉ đối soát / bookkeeping.

## Sales eligibility (doanh số đủ điều kiện)
- Cột `orders.sales_eligible_at` + migration `172390`.
- Cron hourly `order-sales-eligible`: DELIVERED + hết `RMA_WINDOW_DAYS` + không RMA active → set eligible, insert settlement, emit `ORDER_SALES_ELIGIBLE` (referral + rank).
- `DELIVERED` alone không còn tạo settlement / credit referral.
- REFUNDED → clear eligible; void settlement `PENDING_RECONCILE` (`VOIDED`).

## GLOBAL fund (quý)
- Job `QuarterlyGlobalFundJob`: cron `0 0 1 1,4,7,10 *` snapshot hạng; `0 2 1 1,4,7,10 *` chi quỹ (Asia/Taipei).
- Period key `2026Q2`. GMV = `SUM(subtotal)` theo `sales_eligible_at` trong quý GMT+8, `status != REFUNDED`.
- % mỗi quỹ: `FinanceConfigService.getGlobalFundPercent()` (Finance `commissionPercent`, fallback 2%). Tiers: Rank `globalFundTier`.
- Snapshot `quarterly_rank_snapshots` tại cutoff cuối quý; re-run chỉ đọc snapshot. User `status != ACTIVE` tại snapshot không chia.
- Empty tier → `COMPANY_KEPT`. Idempotency `GLOBAL:{year}Q{n}:{tier}:{userId}`. Policy `quarterly-global-v1`.
- Nếu bất kỳ tháng trong quý đã có GLOBAL `PAID` (job tháng cũ) → skip quý.
- FX khóa ngày Q+1 (`quarterly_fx_locks`) — chỉ báo cáo/hiển thị; credit ví vẫn TWD → PTS.
- Admin: `GET /admin/mlm/commissions/quarterly-overview`, `POST /admin/mlm/commissions/run-quarterly`.
- TEAM / LOYALTY vẫn job tháng (`run-monthly`).

## Known follow-ups
- T17/T18/T21 automation sâu hơn (công nợ điểm sau RMA, force-complete edge)
- Điều chỉnh phí sàn báo cáo sau RMA full (T19)

## RMA (đã triển khai trên nhánh)
Seller-first: `REQUESTED`…`COMPLETED` / `GOODS_RETURN_*`→`CLOSED`.  
Refund proof bắt buộc trước `REFUND_SENT`.  
Uphold reject / hết hạn dispute → seller gửi hàng lại buyer rồi mới đóng.  
Migrations: `172350` seller-first, `172360` refund proof, `172370` goods return.  
Plan: `rma_seller-first_flow_201a7262`.
