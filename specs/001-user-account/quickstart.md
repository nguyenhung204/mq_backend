# Quickstart: User Account

**Feature**: `001-user-account` | **Date**: 2026-07-17

Validate user account behavior end-to-end against [spec.md](./spec.md), [data-model.md](./data-model.md), and [contracts/](./contracts/).

## Prerequisites

- NestJS modular monolith with Prisma + PostgreSQL + Redis + BullMQ mail worker
- Seed roles: BUYER, ADMIN, SUPER_ADMIN with permissions
- Seed Admin user for Story 3 scenarios
- Mail catcher (Mailhog) or mock processor to assert queued jobs

## Setup (outline)

```bash
cp .env.example .env   # DATABASE_URL, REDIS_URL, JWT secrets, RESEND_API_KEY
pnpm install
pnpm exec prisma migrate dev
pnpm run prisma:seed   # roles + admin user
pnpm run start:dev
```

## Validation scenarios

### V1 — Customer registration with OTP (Story 1)

1. `POST /auth/register` with new email + valid password → 200, OTP job enqueued, **no User row** yet.
2. Invalid email format → 400, no OTP.
3. Duplicate email → 409, no OTP.
4. `POST /auth/register/verify-otp` with wrong code → 400, still no User.
5. Correct OTP → 201, User ACTIVE, role BUYER, access+refresh tokens returned.
6. `GET /users/me` with token → profile visible; redirect/Home access per client.

**Expect**: SC-001, SC-002, SC-003, SC-004.

### V2 — Sign-in (Story 2)

1. ACTIVE BUYER correct credentials → 200 + tokens.
2. Wrong password → 401 generic message.
3. LOCKED user → 403/401 locked message.
4. After Admin soft DELETE (V3), same credentials → denied; email may register as a new account.

**Expect**: Story 2 acceptance scenarios.

### V3 — Admin lock, unlock, delete (Story 3)

1. BUYER signed in; Admin `POST /admin/users/{id}/lock` → 200, status LOCKED, mail job queued, admin response immediate.
2. BUYER prior access token → 401 on protected route within 30s.
3. Admin UNLOCK → ACTIVE, mail queued; old tokens still invalid; new sign-in works.
4. Admin DELETE → 204, User status DELETED (row kept); email can register again (V1).

**Expect**: SC-005, SC-006, SC-007.

### V4 — Profile and password (Story 4)

1. Update fullName only → 200, refreshed profile.
2. Invalid field format → 400, no save.
3. Email change: request OTP to new email → verify → email updated.
4. Wrong email OTP → email unchanged.
5. Password change with wrong current → 400.
6. Password change with correct current → 200.
7. Unauthenticated profile call → 401.

**Expect**: SC-008, SC-009.

### V4b — Forgot password (Story 5)

1. `POST /auth/forgot-password/request-otp` with ACTIVE email → 200 generic; OTP_PASSWORD_RESET queued.
2. Unknown email → 200 same message; no OTP mail.
3. `POST /auth/forgot-password/reset` with OTP + newPassword → 200; old password fails sign-in; new password works.
4. Wrong OTP → 400; password unchanged.

### V5 — OTP edge cases

1. Expired OTP (>10 min) → reject.
2. Exceed verify attempts → reject, require new OTP.
3. Resend within cooldown → 429.

## References

- API: [contracts/auth-api.yaml](./contracts/auth-api.yaml)
- Events: [contracts/events.md](./contracts/events.md)
- Plan: [plan.md](./plan.md)

## Out of scope here

HTTP e2e against live PostgreSQL/Redis/BullMQ (optional). Unit + integration suites under `tests/unit/auth`, `tests/unit/users`, `tests/integration/user-account`, and wired `001` cases in `tests/business-flows/all-specs.flows.spec.ts` validate V1–V5 against in-memory adapters matching the same service contracts.

### Env gaps (2026-07-17 implement)

- Services currently use `MemoryStore` + in-process mail queue so Jest runs without Docker Postgres/Redis.
- Production wiring: set `DATABASE_URL` / `REDIS_URL`, run `pnpm exec prisma migrate dev` + `pnpm run prisma:seed`, then swap repositories to Prisma/ioredis/BullMQ workers.
- `JWT_ACCESS_SECRET` / `JWT_REFRESH_SECRET` must be ≥32 chars in non-dev environments.
- Mail: set `RESEND_API_KEY` + `MAIL_FROM` (verified domain in Resend). Without the key, jobs are recorded only (tests use this path).

