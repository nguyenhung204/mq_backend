# Payment & Finance — Entity Reference (MVP)

Branch: `feat/010-payment-finance`  
Specs: `specs/007-payment-finance/flow-01…04.png`  
FE guide: `contracts/fe-guide-payment-finance.md`

## Decisions

| Topic | Decision |
|-------|----------|
| Bank / payment gateway | **Stub** — COMPLETED + audit, no real transfer |
| Seller payout source | Aggregate `SellerSettlement` `PENDING_RECONCILE` |
| User wallet withdraw | **Out of scope** (009) |
| Commission credit | **Out of scope** (010); store `%` on FinanceConfig only |
| Landing cost | Stateless API; promo amounts passed in body |

## New entities

### `finance_configs`
- `platformFeePercent`, `commissionPercent`
- `gatewayName`, `apiKeyEnc`, `secretKeyEnc`
- `status`: `PENDING_APPROVAL` \| `ACTIVE` \| `REJECTED`

### `seller_payouts`
- Period + shop; `grossRevenue`, `platformFee`, `shippingFee`, `netAmount`
- `status`: `PENDING` \| `REJECTED` \| `COMPLETED`

### `seller_payout_items`
- Links payout ↔ settlement (unique `settlementId`)

## Extended

### `seller_settlements.status`
- `PENDING_RECONCILE` \| `INCLUDED_IN_PAYOUT` \| `PAID_OUT`

## No entity
- Landing cost (DTO only)
- Transaction report = aggregate Order + Payout (+ optional export file on MinIO)

## Permissions

| Permission | Role note |
|------------|-----------|
| `CONFIG_FEE` | Super Admin `ALL` (submit); Accountant `APPROVE`; **Admin NONE** |
| `CONFIG_PAYMENT` | Same pattern as fee (reserved) |
| `PAYOUT_SELLER` | Accountant create; Admin/Acc approve |
| `CALC_LAND_COST` | Seller / Acc / Admin / CS |
| `VIEW_TRANSACT` / `EXPORT_REPORT` | Seller shop-scoped; Acc/Admin all |

FE guide (full): [`contracts/fe-guide-payment-finance.md`](./contracts/fe-guide-payment-finance.md)  
Hub: [`docs/frontend-integration.md`](../../docs/frontend-integration.md) §7

