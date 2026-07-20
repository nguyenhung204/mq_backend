# Research: User Account

**Feature**: `001-user-account` | **Date**: 2026-07-17

## 1. Authentication model

**Decision**: JWT **access token** (short-lived, 15m) + **refresh token** (7d) stored hashed in PostgreSQL `RefreshToken` table; access token carries `sub`, `roles`, `sessionVersion`.

**Rationale**: Constitution mandates JWT + refresh; DB-backed refresh enables rotation and per-device revoke; session version bump on LOCK invalidates all outstanding access tokens without scanning every JWT.

**Alternatives considered**: Session-only cookies (rejected — mobile/API clients need bearer); access-only JWT (no revoke on LOCK without denylist).

## 2. OTP storage & delivery

**Decision**: Redis keys `otp:{purpose}:{email}` with **hashed 6-digit code**, TTL **10 minutes**, max **5 verify attempts**, resend cooldown **60s**, max **5 sends/hour/email**. Purposes: `REGISTER`, `EMAIL_CHANGE`.

**Rationale**: No User row until registration OTP succeeds (FR-004); Redis TTL auto-expires abandoned flows; hashing limits leak impact.

**Alternatives considered**: OTP in PostgreSQL (works but heavier for ephemeral data); plaintext OTP in Redis (rejected).

## 3. Registration account creation timing

**Decision**: Two-phase — (1) `POST /auth/register` validates email/password, stores OTP in Redis only; (2) `POST /auth/register/verify-otp` creates User + Credential + BUYER role in one transaction, issues tokens, deletes OTP.

**Rationale**: Spec FR-004/FR-005 — account exists only after OTP success; atomic role assignment FR-006.

**Alternatives considered**: PENDING user row before OTP (rejected — spec says no account until verified).

## 4. Password hashing

**Decision**: **argon2id** via `@node-rs/argon2` or `argon2` with per-user salt; minimum **8 characters** (spec assumption).

**Rationale**: Modern default; constitution FR-005 non-reversible storage.

**Alternatives considered**: bcrypt (acceptable fallback); plaintext (forbidden).

## 5. Force logout on LOCK

**Decision**: On LOCK — increment `User.sessionVersion`, revoke all `RefreshToken` rows for user, set Redis `session:revoked:{userId}` flag with TTL = access token max life. JwtStrategy rejects tokens where `token.sessionVersion < user.sessionVersion`.

**Rationale**: FR-011 immediate invalidation; SC-005 within 30s; UNLOCK does not restore old sessions (spec edge case).

**Alternatives considered**: Access-token blocklist only (incomplete without refresh revoke); wait for natural expiry (rejected).

## 6. Admin DELETE — soft vs physical

**Decision (updated 2026-07)**: **Soft DELETE** — `status = DELETED`, session invalidate, email freed via tombstone (`deleted.{userId}@deleted.local`), User/Credential rows retained for FK/audit. Same original email may register again as a new account.

**Rationale**: Product decision to prefer recoverability / compliance over physical removal; aligns with Constitution soft-delete default. FR-013 updated accordingly.

**Alternatives considered**: Soft delete + anonymize (rejected — conflicts with SC-006 email reuse semantics and approved diagram).

## 7. Email notification queue

**Decision**: BullMQ queue `mail.notifications` — jobs `account.locked`, `account.unlocked`, `account.deleted`, `otp.send`. Admin API returns success after DB mutation + enqueue; processor retries with backoff.

**Rationale**: FR-014 admin success must not wait on SMTP; decouples delivery failures from account state.

**Alternatives considered**: Inline `await sendMail()` (blocks admin UX); fire-and-forget without queue (no retry/observability).

## 8. RBAC roles & permissions

**Decision**: Roles `BUYER`, `ADMIN`, `SUPER_ADMIN` via `Role` + `UserRole` join. Permissions: `users:read`, `users:lock`, `users:unlock`, `users:delete`. Admin and SuperAdmin both granted shop/user admin perms unless split later.

**Rationale**: Spec assumption; constitution permission-based RBAC; extensible for finer splits.

**Alternatives considered**: Role-only checks without permissions (rejected — constitution III).

## 9. Profile photo storage

**Decision**: Upload to object storage (S3-compatible) or local `uploads/` in dev; store URL on `User.avatarUrl`. Validation: max 5MB, jpeg/png/webp.

**Rationale**: FR-017 photo field; keeps DB lean.

**Alternatives considered**: Base64 in DB (rejected — size/performance).

## 10. Audit logging

**Decision**: Append-only `AuditLog` table — action enum, actorId, targetUserId, metadata JSON (old/new status, IP), outcome, timestamp. Written in same transaction as mutation where possible.

**Rationale**: FR-022 / Principle VI for lock/unlock/delete and password/email changes.

**Alternatives considered**: stdout only (rejected).

## 11. Rate limiting & security UX

**Decision**: Generic **"Invalid email or password"** on sign-in failure (FR-008); separate messages for LOCKED; `@nestjs/throttler` on register/OTP/sign-in endpoints.

**Rationale**: Prevents account enumeration while honoring LOCKED distinction.

**Alternatives considered**: Distinct "user not found" (rejected).
