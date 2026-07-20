# Tasks: User Account

**Regenerated from plan.md + design artifacts (2026-07-17). Previous tasks.md replaced entirely.**

**Input**: Design documents from `/specs/001-user-account/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: **REQUIRED** (TDD) — unit tests under `tests/unit/`; integration tests under `tests/integration/user-account/` mapped to quickstart V1–V5.

**Organization**: Tasks grouped by user story to enable independent implementation and testing.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: US1, US2, US3, US4 — user story phases only
- Include exact file paths in descriptions

## Path Conventions

- **MQ Shopping (modular monolith)**: `src/modules/auth/`, `src/modules/users/`, `src/common/`, `src/auth/`, `src/prisma/`, `tests/unit/`, `tests/integration/user-account/`

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Scaffold auth and users domain modules per plan.md

- [X] T001 Create `AuthModule` scaffold (controller, service, repository) in `src/modules/auth/auth.module.ts`
- [X] T002 Create `UsersModule` scaffold (controllers, service, repository, audit) in `src/modules/users/users.module.ts`
- [X] T003 [P] Add NestJS, Prisma, argon2, `@nestjs/jwt`, Passport, Redis, BullMQ, Swagger deps in `package.json`
- [X] T004 [P] Register `AuthModule` and `UsersModule` in `src/app.module.ts`
- [X] T005 [P] Add env vars (`DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `OTP_TTL_MINUTES`) to `.env.example`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Prisma entities, JWT/RBAC, OTP, sessions, mail queue — MUST complete before user stories

**⚠️ CRITICAL**: No user story work begins until this phase is complete

- [X] T006 Add Prisma models `User`, `Credential`, `Role`, `UserRole`, `RefreshToken`, `AuditLog` per `data-model.md` in `src/prisma/schema.prisma`
- [X] T007 [P] Create migration and seed roles BUYER/ADMIN/SUPER_ADMIN with permissions in `src/prisma/seed.ts`
- [X] T008 [P] Implement JWT strategy in `src/modules/auth/strategies/jwt.strategy.ts` with `sessionVersion` check per `research.md`
- [X] T009 [P] Implement `JwtAuthGuard` and `PermissionsGuard` in `src/modules/auth/guards/jwt-auth.guard.ts` and `src/modules/auth/guards/permissions.guard.ts`
- [X] T010 [P] Implement shared API envelope + validation pipe in `src/common/http/response.interceptor.ts`
- [X] T011 [P] Implement Redis client module in `src/common/redis/redis.module.ts`
- [X] T012 [P] Implement `OtpService` (REGISTER/EMAIL_CHANGE, hashed code, TTL, rate limits) in `src/modules/auth/otp.service.ts`
- [X] T013 [P] Implement `SessionService` (access+refresh issue, rotation, revoke) in `src/modules/auth/session.service.ts`
- [X] T014 [P] Configure BullMQ mail queue and `mail.processor.ts` for OTP + admin templates in `src/common/mail/mail.processor.ts`
- [X] T015 [P] Implement `AuditService` append-only logging in `src/modules/users/audit.service.ts`
- [X] T016 Implement `AuthRepository` Prisma access in `src/modules/auth/auth.repository.ts`
- [X] T017 Implement `UsersRepository` Prisma access in `src/modules/users/users.repository.ts`

**Checkpoint**: Foundation ready — user story implementation can begin

---

## Phase 3: User Story 1 - Customer registers with OTP → BUYER + auto sign-in (Priority: P1) 🎯 MVP

**Goal**: Two-phase registration — OTP in Redis only until verify; atomic User + Credential + BUYER role + session.

**Independent Test**: quickstart V1 — new email → OTP → ACTIVE BUYER + tokens; invalid/duplicate/wrong OTP never creates account.

### Tests for User Story 1 (REQUIRED — write first)

- [X] T018 [P] [US1] Write failing unit tests for register validation and OTP gate in `tests/unit/auth/auth.service.registration.spec.ts`
- [X] T019 [P] [US1] Write failing integration test mapping quickstart V1 in `tests/integration/user-account/registration.integration.spec.ts`

### Implementation for User Story 1

- [X] T020 [P] [US1] Create `RegisterDto`, `VerifyOtpDto`, `ResendOtpDto` in `src/modules/auth/dto/register.dto.ts`
- [X] T021 [US1] Implement `AuthService.register` — validate email, 409 duplicate, enqueue OTP, no User row in `src/modules/auth/auth.service.ts`
- [X] T022 [US1] Implement `AuthService.verifyRegistrationOtp` — atomic User+Credential+BUYER transaction, issue tokens in `src/modules/auth/auth.service.ts`
- [X] T023 [US1] Expose `POST /auth/register`, `/auth/register/verify-otp`, `/auth/register/resend-otp` per `contracts/auth-api.yaml` in `src/modules/auth/auth.controller.ts`
- [X] T024 [US1] Enqueue `mail.send` template OTP_REGISTER via BullMQ in `src/modules/auth/auth.service.ts`
- [X] T025 [US1] Write `AuditLog` USER_REGISTERED on successful verify in `src/modules/users/audit.service.ts`
- [X] T026 [US1] Emit domain event `user.registered` per `contracts/events.md` in `src/modules/auth/auth.service.ts`

**Checkpoint**: US1 fully functional and independently testable

---

## Phase 4: User Story 2 - Returning customer signs in (Priority: P1)

**Goal**: Email/password sign-in for ACTIVE BUYER; deny LOCKED and physically deleted accounts; refresh rotation.

**Independent Test**: quickstart V2 — ACTIVE → tokens; wrong password → generic 401; LOCKED → 403; deleted → 401.

### Tests for User Story 2 (REQUIRED — write first)

- [X] T027 [P] [US2] Write failing unit tests for sign-in status rules in `tests/unit/auth/auth.service.sign-in.spec.ts`
- [X] T028 [P] [US2] Write failing integration test mapping quickstart V2 in `tests/integration/user-account/sign-in.integration.spec.ts`

### Implementation for User Story 2

- [X] T029 [P] [US2] Create `SignInDto` and refresh token DTO in `src/modules/auth/dto/sign-in.dto.ts`
- [X] T030 [US2] Implement `AuthService.signIn` — argon2 verify, ACTIVE/LOCKED/deleted checks, generic failure in `src/modules/auth/auth.service.ts`
- [X] T031 [US2] Expose `POST /auth/sign-in`, `/auth/refresh`, `/auth/sign-out` per `contracts/auth-api.yaml` in `src/modules/auth/auth.controller.ts`
- [X] T032 [US2] Persist hashed `RefreshToken` rows and rotation on refresh in `src/modules/auth/session.service.ts`
- [X] T033 [US2] Apply `@nestjs/throttler` on register/OTP/sign-in routes in `src/modules/auth/auth.controller.ts`

**Checkpoint**: US1 + US2 independently testable

---

## Phase 5: User Story 3 - Admin locks, unlocks, or permanently deletes a customer (Priority: P2)

**Goal**: RBAC-gated LOCK (force session invalidation + async email), UNLOCK, soft DELETE (`DELETED`); admin list paginated.

**Independent Test**: quickstart V3 — LOCK → sessions dead within 30s; UNLOCK → ACTIVE; DELETE → status DELETED, email reusable; admin success not blocked by mail.

### Tests for User Story 3 (REQUIRED — write first)

- [X] T034 [P] [US3] Write failing unit tests for lock/unlock/delete mutations in `tests/unit/users/users.service.admin.spec.ts`
- [X] T035 [P] [US3] Write failing integration test mapping quickstart V3 in `tests/integration/user-account/admin-account.integration.spec.ts`

### Implementation for User Story 3

- [X] T036 [US3] Implement `UsersService.lockUser` — status LOCKED, increment `sessionVersion`, revoke refresh tokens in `src/modules/users/users.service.ts`
- [X] T037 [US3] Implement `UsersService.unlockUser` and `UsersService.deleteUser` physical cascade per `research.md` in `src/modules/users/users.service.ts`
- [X] T038 [US3] Enqueue async `account.locked`/`account.unlocked`/`account.deleted` mail jobs in `src/common/mail/mail.processor.ts`
- [X] T039 [US3] Expose `GET /admin/users`, `POST /admin/users/{userId}/lock`, `/unlock`, `DELETE /admin/users/{userId}` in `src/modules/users/users-admin.controller.ts`
- [X] T040 [US3] Enforce permissions `users:lock`, `users:unlock`, `users:delete` via `PermissionsGuard` in `src/modules/users/users-admin.controller.ts`
- [X] T041 [US3] Audit USER_LOCKED/UNLOCKED/DELETED with actor metadata in `src/modules/users/audit.service.ts`
- [X] T042 [US3] Emit `user.locked`, `user.unlocked`, `user.deleted` events per `contracts/events.md` in `src/modules/users/users.service.ts`

**Checkpoint**: US3 independently testable atop US1/US2 fixtures

---

## Phase 6: User Story 4 - Customer updates profile or changes password (Priority: P2)

**Goal**: Signed-in profile update; email change via OTP on new email; password change requires current password.

**Independent Test**: quickstart V4 — name update; email OTP flow; wrong OTP blocked; password change rules; unauthenticated → 401.

### Tests for User Story 4 (REQUIRED — write first)

- [X] T043 [P] [US4] Write failing unit tests for profile/email/password rules in `tests/unit/users/users.service.profile.spec.ts`
- [X] T044 [P] [US4] Write failing integration test mapping quickstart V4 in `tests/integration/user-account/profile.integration.spec.ts`

### Implementation for User Story 4

- [X] T045 [P] [US4] Create `UpdateProfileDto`, `ChangePasswordDto`, `RequestEmailOtpDto` in `src/modules/users/dto/`
- [X] T046 [US4] Implement `GET /users/me` and `PATCH /users/me` profile fields in `src/modules/users/users.controller.ts`
- [X] T047 [US4] Implement email-change OTP request/verify via `OtpService` EMAIL_CHANGE in `src/modules/users/users.service.ts`
- [X] T048 [US4] Expose `POST /users/me/email/request-otp`, `/users/me/email/verify-otp`, `PATCH /users/me/password` per `contracts/auth-api.yaml` in `src/modules/users/users.controller.ts`
- [X] T049 [US4] Reject 409 when new email already used by another account in `src/modules/users/users.service.ts`
- [X] T050 [US4] Verify current password before argon2 hash update in `src/modules/users/users.service.ts`
- [X] T051 [US4] Audit PROFILE_UPDATED/EMAIL_CHANGED/PASSWORD_CHANGED in `src/modules/users/audit.service.ts`

**Checkpoint**: All user stories independently functional

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: Swagger, OTP edge cases, business-flow wiring, quickstart validation

- [X] T052 [P] Add Swagger decorators to `src/modules/auth/auth.controller.ts` and `src/modules/users/users.controller.ts` matching `contracts/auth-api.yaml`
- [X] T053 [P] Write integration test mapping quickstart V5 OTP edge cases in `tests/integration/user-account/otp-edge.integration.spec.ts`
- [X] T054 Run `npm test -- tests/unit/auth tests/unit/users tests/integration/user-account` and fix regressions
- [X] T055 Un-skip and wire `001 — User Account business flows` cases in `tests/business-flows/all-specs.flows.spec.ts`
- [X] T056 Validate quickstart.md V1–V5 scenarios end-to-end and document any env gaps in `specs/001-user-account/quickstart.md`
- [X] T057 Code review: no business logic in controllers; transactions remain in services per constitution

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: Can start immediately
- **Foundational (Phase 2)**: Depends on Setup — **BLOCKS** all user stories
- **US1 (Phase 3)**: After Foundational — **MVP**
- **US2 (Phase 4)**: After Foundational; shares auth module with US1
- **US3 (Phase 5)**: After US1/US2 (needs customer accounts + sessions)
- **US4 (Phase 6)**: After US2 (authenticated customer flows)
- **Polish (Phase 7)**: After desired stories complete

### User Story Dependencies

- **US1**: Independent once foundation ready
- **US2**: Independent once foundation ready; reuses JWT/session from US1
- **US3**: Depends on US1/US2 for fixtures and session invalidation
- **US4**: Depends on US2 for authenticated access

### Within Each User Story

- Write/fail tests before service wiring (TDD)
- DTOs → Service → Controller → integration green
- Controllers MUST NOT contain business rules or transaction boundaries

### Parallel Opportunities

- T003–T005 in Setup
- T007–T015 in Foundational (after T006 schema)
- Per-story test tasks (T018–T019, T027–T028, T034–T035, T043–T044) in parallel
- T020 and T045 DTO tasks in parallel across stories once foundation ready

---

## Parallel Example: User Story 1

```bash
# Write failing tests first:
npm test -- tests/unit/auth/auth.service.registration.spec.ts
npm test -- tests/integration/user-account/registration.integration.spec.ts

# Implement T020–T026 until both suites green
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1–2
2. Complete Phase 3 (US1 registration + OTP + BUYER + auto sign-in)
3. **STOP and VALIDATE** quickstart V1 + registration integration tests
4. Demo register → Home signed in

### Incremental Delivery

1. Setup + Foundational → platform ready
2. US1 → MVP customer onboarding
3. US2 → returning sign-in + refresh
4. US3 → admin trust & safety controls
5. US4 → self-service profile/password
6. Polish → business-flow suite + Swagger + quickstart V5

---

## Notes

- [P] = different files, no incomplete dependencies
- [USn] maps to spec.md user stories
- Physical DELETE for admin removal is intentional per plan Complexity Tracking
- Admin/OTP email notifications MUST be async — API success MUST NOT await SMTP
- OtpChallenge is Redis-only (logical entity in data-model.md); no Prisma table
