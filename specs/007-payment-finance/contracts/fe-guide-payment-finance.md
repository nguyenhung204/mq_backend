# 007 — Payment & Finance · Frontend Integration Guide

> **Base URL:** `/api/v1`  
> **Branch:** `feat/010-payment-finance`  
> **Auth:** cookie JWT `credentials: 'include'`

## MVP notes

- Gateway/bank on payout approve = **stub** (no real money move).
- Checkout promo apply still out of scope; landing-cost accepts discount fields in body.
- User wallet withdraw = module **009**, not these APIs.

## Endpoints (summary)

| Area | Method | Path | Permission |
|------|--------|------|------------|
| Config create | POST | `/admin/finance/configs` | `CONFIG_FEE` ALL |
| Config pending/active | GET | `/admin/finance/configs?status=` | `CONFIG_FEE` |
| Config approve/reject | POST | `/admin/finance/configs/:id/approve\|reject` | `CONFIG_FEE` APPROVE+ |
| Payout create | POST | `/admin/payouts` | `PAYOUT_SELLER` |
| Payout list | GET | `/admin/payouts` | `PAYOUT_SELLER` |
| Payout approve/reject | POST | `/admin/payouts/:id/approve\|reject` | `PAYOUT_SELLER` APPROVE+ |
| Landing cost | POST | `/finance/landing-cost` | `CALC_LAND_COST` |
| Transactions | GET | `/finance/transactions` | `VIEW_TRANSACT` |
| Export | POST | `/finance/reports/export` | `EXPORT_REPORT` |

## Create payout body

```json
{
  "shopId": "uuid",
  "periodStart": "2026-07-01T00:00:00.000Z",
  "periodEnd": "2026-07-31T23:59:59.000Z"
}
```

## Landing cost body (example)

```json
{
  "items": [{ "unitPrice": "10.00", "quantity": 2, "discount": "1.00" }],
  "shippingFee": "5.00",
  "vatAmount": "1.50",
  "packagingFee": "0.50",
  "promoDiscount": "0"
}
```

## Types (sketch)

```ts
type FinanceConfigStatus = "PENDING_APPROVAL" | "ACTIVE" | "REJECTED";
type PayoutStatus = "PENDING" | "REJECTED" | "COMPLETED";
type SettlementStatus = "PENDING_RECONCILE" | "INCLUDED_IN_PAYOUT" | "PAID_OUT";
```

## Hook notes (for later modules)

- **009 Wallet withdraw**: separate `PayoutRequest` entity — do not reuse `seller_payouts`.
- **010 Commission**: on order `DELIVERED`, read ACTIVE `FinanceConfig.commissionPercent` and credit upline wallets; comment hook exists in `order-status.service.ts`.
