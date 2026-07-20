# Data Model: Shop Onboarding

**Feature**: `002-shop-onboarding` | **Date**: 2026-07-17

## Entities

### Shop

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| ownerId | UUID | FK User (BUYER applicant) |
| name | String | Display shop name |
| nameNormalized | String | Lowercase trim for unique index |
| taxId | String | Digits only, max 15 |
| countryCode | String | ISO 3166-1 alpha-2 |
| documentUrl | String | Evidence image/PDF URL |
| documentMime | String? | |
| status | Enum | PENDING \| APPROVED \| REJECTED |
| rejectionReason | String? | Max 150 chars; set on reject/violation |
| violationFlag | Boolean | Default false; true when violation lock |
| isSuspended | Boolean | Default false; true on violation for seller/listing gates |
| version | Int | Optimistic lock |
| createdAt | DateTime | |
| updatedAt | DateTime | |
| approvedAt | DateTime? | |
| rejectedAt | DateTime? | |

**Validation**:
- taxId: `^[0-9]{1,15}$`
- name: 2–100 chars
- rejectionReason: 1–150 when rejecting

**Uniqueness**:
- `nameNormalized` UNIQUE
- `(countryCode, taxId)` UNIQUE (active shops — all non-deleted rows)
- Partial: one PENDING/APPROVED per `ownerId`

### AdminReviewTicket

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| shopId | UUID | FK Shop |
| type | Enum | NEW_APPLICATION \| VIOLATION |
| status | Enum | OPEN \| CLOSED |
| openedAt | DateTime | |
| closedAt | DateTime? | When approved/rejected/handled |
| lastReminderAt | DateTime? | |

### ShopAuditLog

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| shopId | UUID | |
| action | Enum | APPLIED, RESUBMITTED, APPROVED, REJECTED, VIOLATION_LOCKED |
| actorId | UUID | User or Admin |
| priorStatus | Enum? | |
| newStatus | Enum | |
| reason | String? | Rejection/violation reason |
| outcome | Enum | SUCCESS \| FAILURE |
| createdAt | DateTime | |

### UserRole (from 001)

| Field | Usage |
|-------|--------|
| SELLER | Granted on approve; retained on violation (MVP) |

## Relationships

```text
User 1──0..1 Shop (ownerId) [lifecycle: may have REJECTED history in same row]
Shop 1──* ShopAuditLog
Shop 1──* AdminReviewTicket
User 1──* UserRole (BUYER + optional SELLER)
```

## State Transitions

### Shop.status

```text
(none) --BUYER apply--> PENDING
REJECTED --resubmit valid--> PENDING
PENDING --Admin approve--> APPROVED (+ SELLER)
PENDING --Admin reject + reason--> REJECTED
APPROVED --Admin violation--> REJECTED (violationFlag=true, isSuspended=true)
```

### AdminReviewTicket

```text
OPEN --shop leaves PENDING or violation handled--> CLOSED
```

## Indexes

- `Shop.nameNormalized` UNIQUE
- `Shop(countryCode, taxId)` UNIQUE
- `Shop(ownerId)` + partial unique WHERE status IN ('PENDING','APPROVED')
- `Shop.status` for admin queues
- `AdminReviewTicket(status, type)`

## Business Rules Summary

| Rule | Source |
|------|--------|
| BUYER role required to apply | FR-004 |
| Only one PENDING/APPROVED per owner | FR-005 |
| REJECTED may resubmit → PENDING | FR-006 |
| Duplicate name → error | FR-007 |
| Duplicate taxId in country → error | FR-008 |
| Reject requires reason ≤150 | FR-012 |
| Violation only from APPROVED | Story 3 |
