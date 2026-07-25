# 010 — Commission · Frontend Integration Guide

> Base: `/api/v1` · Branch: `feat/012-commission-calculation`

## Endpoints

| Method | Path | Permission |
|--------|------|------------|
| GET | `/mlm/commissions?type=&page=` | `VIEW_MLM_COMSN` |
| GET | `/admin/mlm/ranks` | `CONFIG_MLM` |
| PATCH | `/admin/mlm/users/:userId/rank` | body `{ rank: 1–10 }` |

## Behaviour

- **Referral**: on `DELIVERED` when order has an enrollment SKU → credit F1 referrer (idempotent `REFERRAL:{orderId}`). Commission errors do not roll back delivery.
- **Team / Loyalty / Global**: month-end cron (`0 2 1 * *` UTC) for the previous calendar month.
- Referral % caps at **10%** for ranks 6–10; team differential goes to **13%** at rank 10.
