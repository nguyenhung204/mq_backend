# Tasks: Shop Onboarding

**Regenerated from plan.md + design artifacts (2026-07-17). Previous tasks.md replaced entirely.**

**Input**: Design documents from `/specs/002-shop-onboarding/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md; depends on `001-user-account` (BUYER, Admin JWT/RBAC)

**Tests**: **REQUIRED** (TDD) — unit tests under `tests/unit/shop/`; integration tests under `tests/integration/shop-onboarding/` mapped to quickstart V1–V5.

**Organization**: Tasks grouped by user story to enable independent implementation and testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1, US2, US3 — user story phases only
- Include exact file paths in descriptions

## Path Conventions

- **MQ Shopping (modular monolith)**: `src/modules/shop/`, `src/modules/users/` (grantRole), `src/common/storage/`, `src/prisma/`, `tests/unit/shop/`, `tests/integration/shop-onboarding/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Scaffold shop domain module and storage adapter per plan.md

- [X] T001 Create `ShopModule` scaffold (controllers, service, repository) in `src/modules/shop/shop.module.ts`
- [X] T002 [P] Add multipart upload and S3-compatible storage deps in `package.json`
- [X] T003 [P] Register `ShopModule` in `src/app.module.ts`
- [X] T004 [P] Add shop env vars (`STORAGE_BUCKET`, `STORAGE_LOCAL_PATH`, `SHOP_REMINDER_CRON`) to `.env.example`
- [X] T005 [P] Create storage adapter interface in `src/common/storage/storage.service.ts`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Prisma Shop entities, audit, notifications, UsersService.grantRole hook — MUST complete before user stories

**⚠️ CRITICAL**: No user story work begins until this phase is complete

- [X] T006 Add Prisma models `Shop`, `AdminReviewTicket`, `ShopAuditLog` with indexes per `data-model.md` in `src/prisma/schema.prisma`
- [X] T007 [P] Create migration for composite unique `(countryCode, taxId)`, `nameNormalized`, partial owner index in `src/prisma/migrations/`
- [X] T008 [P] Implement `ShopRepository` Prisma access in `src/modules/shop/shop.repository.ts`
- [X] T009 [P] Implement document upload to storage adapter (jpeg/png/pdf, max 10MB) in `src/common/storage/storage.service.ts`
- [X] T010 [P] Implement `ShopNotificationService` BullMQ enqueue helpers in `src/modules/shop/shop-notification.service.ts`
- [X] T011 [P] Stub `UsersService.grantRole(userId, 'SELLER')` idempotent API from `001` in `src/modules/users/users.service.ts`
- [X] T012 [P] Create shop RBAC permissions `shops:apply`, `shops:approve`, `shops:reject`, `shops:violation` in `src/prisma/seed.ts`
- [X] T013 Implement shared DTO validation helpers for taxId `^[0-9]{1,15}$` in `src/modules/shop/dto/shop-apply.dto.ts`
- [X] T014 Configure BullMQ repeatable job stub for pending reminders in `src/modules/shop/shop-reminder.processor.ts`

**Checkpoint**: Foundation ready — user story implementation can begin

---

## Phase 3: User Story 1 - BUYER submits a shop application (Priority: P1) 🎯 MVP

**Goal**: Multipart apply/resubmit → PENDING; enforce BUYER role, one-shop rule, name/tax uniqueness; Admin notified.

**Independent Test**: quickstart V1 — valid apply → PENDING + admin job; duplicate name/tax/one-shop blocked; REJECTED resubmit allowed.

### Tests for User Story 1 (REQUIRED — write first)

- [X] T015 [P] [US1] Write failing unit tests for apply validations and one-shop rule in `tests/unit/shop/shop.service.apply.spec.ts`
- [X] T016 [P] [US1] Write failing integration test mapping quickstart V1 in `tests/integration/shop-onboarding/apply.integration.spec.ts`

### Implementation for User Story 1

- [X] T017 [P] [US1] Create `ShopApplyDto` multipart fields (name, taxId, countryCode, document) in `src/modules/shop/dto/shop-apply.dto.ts`
- [X] T018 [US1] Implement `ShopService.apply` — BUYER check, one PENDING/APPROVED rule, REJECTED in-place resubmit in `src/modules/shop/shop.service.ts`
- [X] T019 [US1] Enforce global unique `nameNormalized` and `(countryCode, taxId)` uniqueness in `src/modules/shop/shop.service.ts`
- [X] T020 [US1] Upload document, persist `documentUrl`/`documentMime`, set status PENDING in `src/modules/shop/shop.repository.ts`
- [X] T021 [US1] Expose `POST /shops/apply` and `GET /shops/me` per `contracts/shop-api.yaml` in `src/modules/shop/shop.controller.ts`
- [X] T022 [US1] Open `AdminReviewTicket` type NEW_APPLICATION and enqueue `shop.notify.admin.new_application` in `src/modules/shop/shop-notification.service.ts`
- [X] T023 [US1] Write `ShopAuditLog` APPLIED/RESUBMITTED and emit `shop.application.submitted` in `src/modules/shop/shop.service.ts`

**Checkpoint**: US1 fully functional and independently testable

---

## Phase 4: User Story 2 - Admin approves or rejects a PENDING shop (Priority: P1)

**Goal**: Atomic approve → APPROVED + SELLER grant; reject with mandatory reason ≤150 chars; owner notified async; pending reminders.

**Independent Test**: quickstart V2 — approve → BUYER+SELLER; reject without reason blocked; 151-char reason blocked; concurrent approve/reject → 409.

### Tests for User Story 2 (REQUIRED — write first)

- [X] T024 [P] [US2] Write failing unit tests for approve/reject transitions in `tests/unit/shop/shop.service.admin.spec.ts`
- [X] T025 [P] [US2] Write failing integration test mapping quickstart V2 in `tests/integration/shop-onboarding/admin-review.integration.spec.ts`

### Implementation for User Story 2

- [X] T026 [P] [US2] Create `RejectShopDto` (reason 1–150 graphemes) in `src/modules/shop/dto/reject-shop.dto.ts`
- [X] T027 [US2] Implement `ShopService.approve` — `prisma.$transaction` APPROVED + `grantRole(SELLER)` + optimistic lock in `src/modules/shop/shop.service.ts`
- [X] T028 [US2] Implement `ShopService.reject` — require reason, set REJECTED, close review ticket in `src/modules/shop/shop.service.ts`
- [X] T029 [US2] Expose `GET /admin/shops`, `GET /admin/shops/{shopId}`, `POST .../approve`, `POST .../reject` in `src/modules/shop/shop-admin.controller.ts`
- [X] T030 [US2] Enqueue owner jobs `shop.approved` / `shop.rejected` via BullMQ in `src/modules/shop/shop-notification.service.ts`
- [X] T031 [US2] Implement `shop-reminder.processor.ts` daily digest for OPEN NEW_APPLICATION tickets per `research.md`
- [X] T032 [US2] Audit APPROVED/REJECTED with actor and reason in `src/modules/shop/shop.repository.ts`
- [X] T033 [US2] Emit `shop.approved` and `shop.rejected` events per `contracts/events.md` in `src/modules/shop/shop.service.ts`

**Checkpoint**: US1 + US2 independently testable

---

## Phase 5: User Story 3 - Admin handles an APPROVED shop violation (Priority: P2)

**Goal**: Violation lock on APPROVED only → REJECTED + violationFlag + isSuspended; owner contact-Admin guidance; violation reminders.

**Independent Test**: quickstart V4 — violation on APPROVED → REJECTED + flags; PENDING violation blocked; owner `GET /shops/me` shows `contactAdminRequired`.

### Tests for User Story 3 (REQUIRED — write first)

- [X] T034 [P] [US3] Write failing unit tests for violation-lock rules in `tests/unit/shop/shop.service.violation.spec.ts`
- [X] T035 [P] [US3] Write failing integration test mapping quickstart V4 in `tests/integration/shop-onboarding/violation.integration.spec.ts`

### Implementation for User Story 3

- [X] T036 [US3] Implement `ShopService.violationLock` — APPROVED-only, set REJECTED/violationFlag/isSuspended in `src/modules/shop/shop.service.ts`
- [X] T037 [US3] Expose `POST /admin/shops/{shopId}/violation-lock` per `contracts/shop-api.yaml` in `src/modules/shop/shop-admin.controller.ts`
- [X] T038 [US3] Return `contactAdminRequired: true` on `GET /shops/me` when violationFlag in `src/modules/shop/shop.controller.ts`
- [X] T039 [US3] Open `AdminReviewTicket` type VIOLATION and enqueue owner `shop.violation` notification in `src/modules/shop/shop-notification.service.ts`
- [X] T040 [US3] Audit VIOLATION_LOCKED and emit `shop.violation_locked` per `contracts/events.md` in `src/modules/shop/shop.service.ts`

**Checkpoint**: All user stories independently functional

---

## Phase 6: Resubmit & Reminder Coverage (extends US1/US2)

**Purpose**: Integration coverage for quickstart V3 and V5 not covered above

- [X] T041 Write integration test mapping quickstart V3 REJECTED resubmit in `tests/integration/shop-onboarding/resubmit.integration.spec.ts`
- [X] T042 Write integration test mapping quickstart V5 pending reminder job in `tests/integration/shop-onboarding/pending-reminder.integration.spec.ts`

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Swagger, business-flow wiring, quickstart validation

- [X] T043 [P] Add Swagger decorators to `src/modules/shop/shop.controller.ts` and `shop-admin.controller.ts` matching `contracts/shop-api.yaml`
- [X] T044 Run `npm test -- tests/unit/shop tests/integration/shop-onboarding` and fix regressions
- [X] T045 Un-skip and wire `002 — Shop onboarding business flows` cases in `tests/business-flows/all-specs.flows.spec.ts`
- [X] T046 Validate quickstart.md V1–V5 scenarios end-to-end per `specs/002-shop-onboarding/quickstart.md`
- [X] T047 Code review: approve transaction atomicity; no business logic in controllers

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: Can start after `001` auth foundation
- **Foundational (Phase 2)**: Depends on Setup — **BLOCKS** all user stories
- **US1 (Phase 3)**: After Foundational — **MVP**
- **US2 (Phase 4)**: After US1 (needs PENDING applications)
- **US3 (Phase 5)**: After US2 (needs APPROVED shops)
- **Resubmit/Reminder (Phase 6)**: After US1/US2
- **Polish (Phase 7)**: After desired stories complete

### User Story Dependencies

- **US1**: Independent once foundation + `001` BUYER auth ready
- **US2**: Depends on US1 PENDING fixtures
- **US3**: Depends on US2 APPROVED fixtures

### Within Each User Story

- Write/fail tests before service wiring (TDD)
- DTOs → Service (transaction) → Controller → integration green

### Parallel Opportunities

- T002–T005 in Setup
- T007–T012 in Foundational (after T006 schema)
- Per-story test tasks in parallel
- T017 and T026 DTO tasks in parallel across stories

---

## Parallel Example: User Story 1

```bash
npm test -- tests/unit/shop/shop.service.apply.spec.ts
npm test -- tests/integration/shop-onboarding/apply.integration.spec.ts
# Implement T017–T023 until green
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1–2
2. Complete Phase 3 (BUYER apply → PENDING + admin notify)
3. **STOP and VALIDATE** quickstart V1
4. Demo apply → pending queue visible to Admin

### Incremental Delivery

1. Setup + Foundational
2. US1 → seller application entry
3. US2 → approval lifecycle + SELLER role
4. US3 → violation trust & safety
5. Phase 6 + Polish → resubmit, reminders, business-flow suite

---

## Notes

- [P] = different files, no incomplete dependencies
- Approve MUST grant SELLER inside same transaction as APPROVED (FR-014)
- SELLER role is NOT auto-revoked on violation per spec assumptions
- Tax ID uniqueness is per `countryCode`, not global
- Rejection reason max 150 characters (Unicode graphemes)
