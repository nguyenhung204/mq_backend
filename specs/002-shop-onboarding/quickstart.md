# Quickstart: Shop Onboarding

**Feature**: `002-shop-onboarding` | **Date**: 2026-07-17

Validate shop onboarding against [spec.md](./spec.md), [data-model.md](./data-model.md), and [contracts/](./contracts/).

## Prerequisites

- `001-user-account` complete: BUYER and Admin JWT users
- Storage adapter configured (local or S3)
- BullMQ worker for shop notifications + pending reminders
- Mail catcher for notification assertions

## Setup (outline)

```bash
pnpm install
cp .env.example .env   # STORAGE_* , SHOP_REMINDER_CRON, JWT secrets
pnpm exec prisma migrate dev
pnpm run start:dev
# Seed: buyer@example.com (BUYER), admin@example.com (ADMIN)
```

## Validation scenarios

### V1 — BUYER submits application (Story 1)

1. As BUYER, `POST /shops/apply` with unique name, taxId `0123456789`, country `VN`, document upload → 201 PENDING, Admin notification job queued.
2. Unauthenticated → 401.
3. User without BUYER → 403.
4. Second apply while PENDING → 409 only one shop allowed.
5. Duplicate shop name → 409 name exists.
6. Duplicate taxId same country → 409 with country in message.
7. Same taxId different country `TW` → 201 allowed.
8. Invalid taxId (14 digits or letters) → 400.

**Expect**: SC-001, SC-002, SC-003, SC-005.

### V2 — Admin approve / reject (Story 2)

1. Admin lists PENDING → sees application.
2. Approve → 200 APPROVED; owner has BUYER+SELLER; owner notify job queued.
3. New PENDING shop: reject without reason → 400, status unchanged.
4. Reject with reason (150 chars) → REJECTED, reason stored, owner notified.
5. Reject with 151 chars → 400.
6. Non-admin approve → 403.
7. Concurrent approve+reject → one succeeds, one 409.

**Expect**: SC-006, SC-007, SC-009.

### V3 — Resubmit after REJECTED

1. REJECTED owner resubmits with new valid data → PENDING again (same shop id).
2. Resubmit with name/tax now taken by another shop → 409.

**Expect**: SC-004.

### V4 — Violation on APPROVED shop (Story 3)

1. Admin `POST /admin/shops/{id}/violation-lock` on APPROVED → REJECTED, violationFlag, isSuspended, owner notified.
2. Owner views my-shop → contact Admin guidance payload.
3. Violation on PENDING → 409/400 not allowed.
4. Unauthorized → 403.

**Expect**: SC-008.

### V5 — Pending reminders

1. Leave PENDING unprocessed 24h+ (or trigger reminder job manually).
2. Assert Admin digest/reminder job enqueued (FR-011).

## References

- API: [contracts/shop-api.yaml](./contracts/shop-api.yaml)
- Events: [contracts/events.md](./contracts/events.md)
- Plan: [plan.md](./plan.md)

## Out of scope here

Product listing, payout — see `003` and later features.

### Implement notes (2026-07-17)

- Service tests use in-memory store + local `StorageService` (no live S3 required).
- `UsersService.grantRole(userId, 'SELLER')` is called inside approve path (atomic with status update in memory; Prisma `$transaction` when wired).
- Validate with: `pnpm run test:shop` and wired `002` cases in `pnpm run test:flows`.
