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
- `CONFIG_FEE` / `CONFIG_PAYMENT` — config
- `PAYOUT_SELLER` — create/list seller payouts; Admin APPROVE scope to approve
- `CALC_LAND_COST` — landing cost
- `VIEW_TRANSACT` / `EXPORT_REPORT` — reports
