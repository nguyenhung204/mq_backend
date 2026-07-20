# Implementation Plan: Shop Onboarding

**Branch**: `002-shop-onboarding` | **Date**: 2026-07-17 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-shop-onboarding/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Implement seller shop onboarding: **BUYER submits** shop application (name, tax ID, country, document image) → **PENDING** + Admin notification; **Admin approve** → APPROVED + SELLER role (atomic with BUYER retained) or **reject** with mandatory reason ≤150 chars → REJECTED; **REJECTED resubmit** updates same shop to PENDING; **violation handling** on APPROVED shop → REJECTED + owner contact-Admin guidance + continuous Admin reminders.

Technical approach: NestJS `shop` domain module (Controller → Service → Repository), Prisma `Shop` model with status lifecycle, object storage for document URL, BullMQ for Admin/owner notifications and pending-ticket reminders, transactional approve with role grant via `users` module.

## Technical Context

**Language/Version**: TypeScript 5.x on Node.js 20 LTS

**Primary Dependencies**: NestJS 10+, Prisma, PostgreSQL, Redis, BullMQ, JWT/RBAC, class-validator, Swagger, S3-compatible storage (or local dev)

**Storage**: PostgreSQL (shops, audit); object storage (document images); Redis/BullMQ (notifications, reminder scheduler)

**Testing**: Jest unit tests for ShopService (uniqueness, one-shop rule, status transitions); integration tests for apply→approve→SELLER, reject+resubmit, violation lock

**Target Platform**: Linux / containerized NestJS API (modular monolith)

**Project Type**: Modular monolith (NestJS domain modules) — DEFAULT

**Performance Goals**: Application submit p95 &lt; 1s; approve/reject p95 &lt; 500ms; Admin reminder job runs on schedule without blocking API

**Constraints**: Constitution MUST (approval lifecycle, RBAC, audit, transactions on approve); depends on `001` auth/RBAC; tax ID unique per **country**; one PENDING/APPROVED shop per user

**Scale/Scope**: All BUYER→SELLER conversions; prerequisite for `003` product listing

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

Verify against `.specify/memory/constitution.md` (MQ Shopping v1.0.0+):

- [x] **I. Business Flow First**: `flow-01-shop-apply`, `flow-02-shop-admin` + spec clarifications
- [x] **II. Layered Architecture**: Shop logic in Services; Controllers thin; Repositories for Prisma
- [x] **III. Security & RBAC First**: BUYER to apply; Admin permissions for approve/reject/violation
- [x] **IV. Transaction Safety**: Approve applies APPROVED + SELLER grant atomically; concurrent approve/reject safe
- [x] **V. Approval Workflow**: Shop PENDING → APPROVED | REJECTED; violation APPROVED → REJECTED
- [x] **VI. Auditability**: Approve, reject (with reason), violation actions logged
- [x] **VII. API Consistency**: Shared envelope, validation errors, pagination on admin lists
- [x] **Stack**: NestJS + TS + Prisma + PostgreSQL + Redis; DTO + Swagger
- [x] **Tests**: Unit ShopService + integration for apply/approve/reject/violation/resubmit
- [x] **Complexity**: No unjustified deviation (see Complexity Tracking — empty)

**Post-design re-check (Phase 1)**: PASS — contracts enforce reason on reject; composite unique (country, taxId); approve transaction spans shop + role.

## Project Structure

### Documentation (this feature)

```text
specs/002-shop-onboarding/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── shop-api.yaml
│   └── events.md
└── tasks.md             # /speckit-tasks — NOT created by /speckit-plan
```

### Source Code (repository root)

```text
src/
├── modules/
│   ├── shop/
│   │   ├── shop.module.ts
│   │   ├── shop.controller.ts           # BUYER apply, resubmit, my-shop
│   │   ├── shop-admin.controller.ts     # list pending, approve, reject, violation
│   │   ├── shop.service.ts
│   │   ├── shop.repository.ts
│   │   ├── shop-notification.service.ts   # enqueue owner/admin mail + reminders
│   │   ├── shop-reminder.processor.ts     # BullMQ: pending ticket reminders
│   │   └── dto/
│   └── users/                             # from 001 — grant SELLER on approve
├── common/
│   └── storage/                           # document upload adapter
└── prisma/

tests/
├── unit/
│   └── shop/
└── integration/
    └── shop-onboarding/
```

**Structure Decision**: Single `shop` module owns application lifecycle and admin review; calls `UsersService.grantRole(userId, 'SELLER')` inside approve transaction.

## Complexity Tracking

> No constitution violations requiring justification.

| Violation | Why Needed | Simpler Alternative Rejected Because |
|-----------|------------|-------------------------------------|
| — | — | — |
