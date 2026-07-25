# 010 — Commission · Frontend Integration Guide

> Branch: `feat/012-commission-calculation`

## User

| Method | Path | Permission |
|--------|------|------------|
| GET | `/mlm/commissions?type=&period=` | `VIEW_MLM_COMSN` |

## Admin

| Method | Path | Permission |
|--------|------|------------|
| PATCH | `/admin/mlm/users/:userId/rank` | `{ rank }` `CONFIG_MLM` |
| GET | `/admin/mlm/rank-configs` | `CONFIG_MLM` / view |

## Rank table (referral cap 10% from rank 6)

See seed `mlm_rank_configs`. Team % up to 13% at rank 10 (differential).
