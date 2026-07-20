# Research: Shop Onboarding

**Feature**: `002-shop-onboarding` | **Date**: 2026-07-17

## 1. Tax ID uniqueness scope

**Decision**: Composite unique constraint **`(countryCode, taxId)`** on `Shop` where status ≠ superseded; tax ID **digits only**, max **15** digits (FR-003; aligns with `flow-01-shop-apply.png`).

**Rationale**: Spec FR-008 — same tax ID allowed in different countries; reject duplicates within same country with message naming country.

**Alternatives considered**: Global taxId unique (rejected — cross-country collision); no DB constraint (rejected — race safety).

## 2. Country source for tax uniqueness

**Decision**: Explicit **`countryCode`** field on shop application form (ISO 3166-1 alpha-2, e.g. `VN`, `TW`); required on submit.

**Rationale**: Spec assumption — country from form or profile; explicit field avoids ambiguity for tax jurisdiction.

**Alternatives considered**: Derive only from user profile (rejected — applicant may operate in different country).

## 3. One shop per user rule

**Decision**: At most one shop row per `ownerId` in **PENDING or APPROVED** status; **REJECTED** shop updated in place on resubmit (same row → PENDING). Enforced in Service + partial unique index on `ownerId` WHERE status IN ('PENDING','APPROVED').

**Rationale**: FR-005/FR-006; resubmit updates existing REJECTED record.

**Alternatives considered**: Multiple shop rows per user (rejected); new row on each resubmit (rejected — complicates one-shop rule).

## 4. Shop name uniqueness

**Decision**: Global unique **`name`** (case-insensitive collation or normalized lowercase column `nameNormalized`).

**Rationale**: FR-007 shop name already exists error.

**Alternatives considered**: Unique per country (not in spec).

## 5. Document image storage

**Decision**: Upload via multipart to storage adapter; persist **`documentUrl`** + **`documentMime`** on Shop; allowed jpeg/png/pdf; max 10MB; virus scan hook stub for later.

**Rationale**: FR-001 supporting document; keeps binary out of PostgreSQL.

**Alternatives considered**: Base64 in DB (rejected).

## 6. Approve atomicity (shop + SELLER role)

**Decision**: Single `prisma.$transaction`: update Shop → APPROVED, insert audit, call `UsersService.grantRole(ownerId, SELLER)` (idempotent if already SELLER), enqueue owner notification **after** commit.

**Rationale**: FR-014 no partial approve; constitution IV.

**Alternatives considered**: Eventual role grant (rejected — SC-006).

## 7. Rejection reason validation

**Decision**: Required string, **1–150 characters** (Unicode grapheme count), any language; stored in `rejectionReason`; cleared on resubmit to PENDING.

**Rationale**: FR-012/FR-013; edge case 151 chars rejected.

**Alternatives considered**: Optional reason (rejected).

## 8. Violation handling vs application reject

**Decision**: Violation endpoint only when `status = APPROVED`; sets **REJECTED** with `violationFlag = true` and optional reason; does **not** auto-revoke SELLER role (spec assumption — owner contacts Admin). Sets `isSuspended = true` for listing/seller gates in `003`.

**Rationale**: Story 3; distinct from PENDING reject path; enables `003` shop eligibility check.

**Alternatives considered**: Separate VIOLATED status (not in spec enum); remove SELLER (deferred).

## 9. Admin continuous notifications

**Decision**: On PENDING create/resubmit, insert **`AdminReviewTicket`** row; BullMQ repeatable job `shop.pending-reminder` (daily) queries open tickets and enqueues Admin digest emails until status leaves PENDING. Violation cases use `violationFlag` tickets with same reminder loop until ops clears manually (future) or status changes.

**Rationale**: FR-011/FR-018 persistent reminders until processed.

**Alternatives considered**: Single email on submit only (rejected).

## 10. Soft delete

**Decision**: Shop uses **status REJECTED** (not deletedAt soft delete); no hard delete in MVP.

**Rationale**: Constitution soft delete preference; REJECTED preserves audit trail and resubmit path.

**Alternatives considered**: Hard delete on reject (rejected — loses history).

## 11. Concurrent admin actions

**Decision**: Optimistic locking via `version` column or `UPDATE ... WHERE status = 'PENDING'` row count check; second approve/reject returns 409 conflict.

**Rationale**: Edge case — one decisive outcome.

**Alternatives considered**: Last-write-wins without check (rejected).

## 12. Owner notification

**Decision**: BullMQ jobs `shop.approved`, `shop.rejected`, `shop.violation` after successful state change; API returns success without awaiting SMTP.

**Rationale**: FR-015/SC-009; mirrors `001` mail pattern.

**Alternatives considered**: Synchronous email (rejected).
