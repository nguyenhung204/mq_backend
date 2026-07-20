# Domain Events: Shop Onboarding

**Feature**: `002-shop-onboarding`

## Produced

### `shop.application.submitted`

| Field | Type | Required |
|-------|------|----------|
| shopId | UUID | yes |
| ownerId | UUID | yes |
| status | string | yes (PENDING) |
| submittedAt | ISO-8601 | yes |

**Consumers**: Admin notification service, reminder ticket opener.

### `shop.approved`

| Field | Type | Required |
|-------|------|----------|
| shopId | UUID | yes |
| ownerId | UUID | yes |
| approvedBy | UUID | yes |
| approvedAt | ISO-8601 | yes |

**Side effects**: grant SELLER (sync in transaction), owner mail job.

### `shop.rejected`

| Field | Type | Required |
|-------|------|----------|
| shopId | UUID | yes |
| ownerId | UUID | yes |
| reason | string | yes |
| rejectedBy | UUID | yes |

### `shop.violation_locked`

| Field | Type | Required |
|-------|------|----------|
| shopId | UUID | yes |
| ownerId | UUID | yes |
| actorId | UUID | yes |
| reason | string | no |

## Job messages (BullMQ)

### `shop.notify.owner`

| Field | Type |
|-------|------|
| shopId | UUID |
| template | APPROVED \| REJECTED \| VIOLATION |
| reason | string? |

### `shop.notify.admin.new_application`

| Field | Type |
|-------|------|
| shopId | UUID |
| ownerId | UUID |

### `shop.pending-reminder` (repeatable)

| Field | Type |
|-------|------|
| runAt | ISO-8601 |

**Processor**: Query OPEN tickets type NEW_APPLICATION; enqueue admin digest.

## Consumed

None for MVP.
