# MLM Wallet (009) — Entity Reference

Branch: `feat/011-mlm-wallet`  
Flows: `flow-01` network · `flow-02` P2P · `flow-03` withdraw · `flow-04` PIN

## Decisions

| Topic | Decision |
|-------|----------|
| Tree | **Closure table** `mlm_closure` + keep `users.referrer_id` |
| P2P lookup | email or userId (no phone) |
| Withdraw | `payout_requests` ≠ finance `seller_payouts` |
| PIN | Argon2 hash; OTP before set |
| Currency | Points (`PTS`), 1 point = 1 TWD; commissions are cut to whole TWD (MQ-03) |

## User extensions

- `referrerId`, `referralCode`, `walletPinHash`, `mlmRank` (1–10), `consecutiveQualifyingMonths`

## Entities

### `wallets`
`userId`, `availableBalance`, `frozenBalance`, `currency`

### `wallet_transactions`
`direction` IN|OUT · `reason` · `amount` · snapshots · `refType`/`refId` · `counterpartyUserId?`

### `payout_requests`
Statuses: PENDING → APPROVED → COMPLETED | REJECTED | PAY_FAILED

### `mlm_closure`
`(ancestorId, descendantId, depth)` — sync on register; depth 0 = self

## Permissions

`GET_REF_LINK`, `VIEW_MLM_TREE`, `SET_WALLET_PIN`, `VIEW_WALLET`, `TRANSFER_P2P`, `CREATE_PAYOUT`, `APPROVE_PAYOUT`, `PROCESS_PAYOUT`
