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

## Known follow-ups
- T17/T18/T21 automation sâu hơn (công nợ điểm sau RMA, force-complete edge)
- Điều chỉnh phí sàn báo cáo sau RMA full (T19)

## RMA (đã triển khai trên nhánh)
Seller-first: `REQUESTED`…`COMPLETED` / `GOODS_RETURN_*`→`CLOSED`.  
Refund proof bắt buộc trước `REFUND_SENT`.  
Uphold reject / hết hạn dispute → seller gửi hàng lại buyer rồi mới đóng.  
Migrations: `172350` seller-first, `172360` refund proof, `172370` goods return.  
Plan: `rma_seller-first_flow_201a7262`.
