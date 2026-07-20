# Implementation Plan: User Account

**Branch**: `001-user-account` | **Date**: 2026-07-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/001-user-account/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Implement MQ Shopping customer account lifecycle: **registration with email OTP** → BUYER role + auto sign-in; **email/password sign-in** with LOCKED/DELETED denial; **Admin LOCK/UNLOCK/soft DELETE** with force session invalidation on LOCK/DELETE and async notification emails; **profile update** (photo, full name, email with OTP) and **password change** (current password required).

Technical approach: NestJS `auth` + `users` domain modules (Controller → Service → Repository), Prisma models for User/Credential/Role/AuditLog, Redis for OTP challenges and refresh-token/session revocation, BullMQ for email jobs, JWT access + refresh with RBAC.

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js 20 LTS

**Primary Dependencies**: NestJS 10+, Prisma, PostgreSQL, Redis, BullMQ (or Nest `@nestjs/bullmq`), Passport JWT, bcrypt/argon2, class-validator, Swagger

**Storage**: PostgreSQL (users, credentials, roles, audit); Redis (OTP, refresh-token denylist, session version cache); BullMQ (email notification queue)

**Testing**: Jest unit tests for AuthService/UsersService; integration tests for register→OTP→session, LOCK force logout, soft DELETE, profile/email OTP, password change

**Target Platform**: Linux / containerized NestJS API (modular monolith)

**Project Type**: Modular monolith (NestJS domain modules) — DEFAULT

**Performance Goals**: Registration + OTP verify p95 &lt; 2s; sign-in p95 &lt; 500ms; LOCK session invalidation visible to client within 30s (SC-005)

**Constraints**: Constitution MUST (layered architecture, RBAC, audit on sensitive ops); **soft DELETE** (`status=DELETED`) for admin account removal (product decision 2026-07); account creation atomic (user + credential + BUYER role); admin ops not blocked by email delivery

**Scale/Scope**: All marketplace customers (BUYER) and Admin/SuperAdmin operators; foundation for `002` shop and downstream features

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

Verify against `.specify/memory/constitution.md` (MQ Shopping v1.0.0+):

- [x] **I. Business Flow First**: Flows `flow-01-registration`, `flow-02-admin-account`, `flow-03-profile` + spec clarifications
- [x] **II. Layered Architecture**: Auth/Users logic in Services; Controllers thin; Repositories for Prisma
- [x] **III. Security & RBAC First**: Public register/OTP/sign-in; protected profile/password; Admin lock/unlock/delete permission-gated
- [x] **IV. Transaction Safety**: Registration commit (user + credential + role) and admin status/delete in DB transactions
- [x] **V. Approval Workflow**: N/A (account statuses ACTIVE/LOCKED/deleted — not shop/product approval)
- [x] **VI. Auditability**: Admin lock/unlock/delete and sensitive profile/password changes logged
- [x] **VII. API Consistency**: Shared envelope, validation errors, conflict on duplicate email, pagination on admin user list
- [x] **Stack**: NestJS + TS + Prisma + PostgreSQL + Redis; DTO + Swagger
- [x] **Tests**: Unit Services + integration for register/OTP, sign-in, LOCK logout, DELETE, profile/email OTP
- [x] **Complexity**: Physical DELETE justified in Complexity Tracking (business override)

**Post-design re-check (Phase 1)**: PASS — contracts and data model keep mutations transactional; OTP and sessions in Redis; no business logic in controllers; audit entity defined.

## Project Structure

### Documentation (this feature)

```text
specs/001-user-account/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── auth-api.yaml
│   └── events.md
└── tasks.md             # /speckit-tasks — NOT created by /speckit-plan
```

### Source Code (repository root)

```text
src/
├── modules/
│   ├── auth/
│   │   ├── auth.module.ts
│   │   ├── auth.controller.ts           # register, OTP, sign-in, refresh, sign-out
│   │   ├── auth.service.ts
│   │   ├── auth.repository.ts
│   │   ├── otp.service.ts               # send/verify, rate limits
│   │   ├── session.service.ts           # JWT issue, refresh rotation, revoke on LOCK
│   │   ├── strategies/
│   │   │   └── jwt.strategy.ts
│   │   ├── guards/
│   │   │   ├── jwt-auth.guard.ts
│   │   │   └── permissions.guard.ts
│   │   └── dto/
│   └── users/
│       ├── users.module.ts
│       ├── users.controller.ts          # profile, password (self-service)
│       ├── users-admin.controller.ts    # lock, unlock, delete (RBAC)
│       ├── users.service.ts
│       ├── users.repository.ts
│       ├── audit.service.ts
│       └── dto/
├── common/
│   ├── mail/
│   │   └── mail.processor.ts            # BullMQ consumer for OTP + admin notifications
│   └── redis/
├── auth/                                # shared decorators, current-user
└── prisma/

tests/
├── unit/
│   ├── auth/
│   └── users/
└── integration/
    └── user-account/
```

**Structure Decision**: Split `auth` (credentials, OTP, sessions) from `users` (profile, admin lifecycle). Shared mail queue module. No separate auth microservice.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| Physical DELETE for admin account removal | Approved business flow `flow-02-admin-account.png` requires permanent record removal; email may register again | Soft delete (constitution default) conflicts with spec FR-013 and SC-006 (email reusable after delete) |
