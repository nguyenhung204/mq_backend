# 009 — MLM Wallet · Frontend Integration Guide

> Base: `/api/v1` · Branch: `feat/011-mlm-wallet` · Auth cookies

## Endpoints

| Method | Path | Permission |
|--------|------|------------|
| GET | `/mlm/referral-link` | `GET_REF_LINK` |
| GET | `/mlm/network-tree?maxDepth=&limit=` | `VIEW_MLM_TREE` |
| POST | `/wallet/pin/request-otp` | `SET_WALLET_PIN` |
| POST | `/wallet/pin/confirm` | `{ otp, pin, confirmPin }` |
| GET | `/wallet` | `VIEW_WALLET` |
| GET | `/wallet/transactions` | `VIEW_WALLET` |
| POST | `/wallet/transfer/preview` | `{ email? \| userId? }` |
| POST | `/wallet/transfer` | `{ …, amount, pin }` |
| POST | `/wallet/withdraw` | `{ amount, bankInfo, pin }` |
| GET | `/admin/wallet/payouts` | `APPROVE_PAYOUT` |
| POST | `/admin/wallet/payouts/:id/approve\|reject\|process` | approve / process |

## Register

Optional `referrerCode` on register (stored through verify-otp flow / Redis pending meta).

## Notes

- Network tree from closure; only own downline (BR_02).
- Withdraw freezes available → frozen until approve/reject/process.
