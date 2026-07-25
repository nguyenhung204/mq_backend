# Commission (010) — Entity Reference

Branch: `feat/012-commission-calculation` (depends on 011)

## Four pillars

1. **TEAM** — differential monthly via closure downline PV (ex-self)
2. **REFERRAL** — enrollment order DELIVERED → direct upline % (cap 10% rank 6+)
3. **GLOBAL** — 2% GMV funds by rank tier; stack; empty → company keeps
4. **LOYALTY** — personal monthly subtotal ≥ 2000 USD × 12 → +28000 USD

## Entities

### `mlm_rank_configs`
rank, name, teamPercent, referralPercent, globalFundTier?

### `commission_ledger`
type REFERRAL|TEAM|GLOBAL|LOYALTY · beneficiary · amounts · idempotencyKey · status

### `monthly_volume_snapshots` (optional)
userId + yearMonth · personalPv · downlinePv
