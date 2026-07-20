# Data Model: User Account

**Feature**: `001-user-account` | **Date**: 2026-07-17

## Entities

### User

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| email | String | Unique, lowercase normalized |
| fullName | String? | Profile |
| avatarUrl | String? | Profile photo URL |
| status | Enum | ACTIVE \| LOCKED \| DELETED |
| sessionVersion | Int | Default 0; increment on LOCK / soft DELETE |
| createdAt | DateTime | |
| updatedAt | DateTime | |

**Validation**: email RFC-like format; fullName 1–200 chars if present.

**Note**: Soft DELETE sets `DELETED` and tombstones email (`deleted.{userId}@deleted.local`); row retained.

### Credential

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| userId | UUID | FK User, unique (1:1) |
| passwordHash | String | argon2id |
| updatedAt | DateTime | Password last changed |

### Role

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| code | String | Unique: BUYER, ADMIN, SUPER_ADMIN |
| name | String | Display |

### UserRole

| Field | Type | Notes |
|-------|------|--------|
| userId | UUID | FK User |
| roleId | UUID | FK Role |
| assignedAt | DateTime | |

**Unique**: (userId, roleId). Registration assigns BUYER.

### RefreshToken

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| userId | UUID | FK User |
| tokenHash | String | Hashed refresh token |
| expiresAt | DateTime | |
| revokedAt | DateTime? | Set on sign-out or LOCK |
| createdAt | DateTime | |

### OtpChallenge (Redis — logical entity)

| Field | Type | Notes |
|-------|------|--------|
| purpose | Enum | REGISTER \| EMAIL_CHANGE |
| email | String | Target email |
| codeHash | String | Hashed OTP |
| payload | Json? | REGISTER: passwordHash preview hash; EMAIL_CHANGE: userId |
| attempts | Int | Max 5 |
| expiresAt | DateTime | 10 min TTL |

### AuditLog

| Field | Type | Notes |
|-------|------|--------|
| id | UUID | PK |
| action | Enum | USER_REGISTERED, USER_LOCKED, USER_UNLOCKED, USER_DELETED, PROFILE_UPDATED, EMAIL_CHANGED, PASSWORD_CHANGED |
| actorId | UUID? | Null for self-register |
| targetUserId | UUID | |
| outcome | Enum | SUCCESS \| FAILURE |
| metadata | Json? | priorStatus, newStatus, fields changed |
| ipAddress | String? | |
| createdAt | DateTime | |

### EmailJob (BullMQ — logical)

| Field | Type | Notes |
|-------|------|--------|
| type | Enum | OTP, ACCOUNT_LOCKED, ACCOUNT_UNLOCKED, ACCOUNT_DELETED |
| to | String | Email |
| payload | Json | Template vars |

## Relationships

```text
User 1──1 Credential
User 1──* UserRole *──1 Role
User 1──* RefreshToken
User 1──* AuditLog (as target)
User 1──* AuditLog (as actor)
```

## State Transitions

### User.status

```text
(none) --register OTP ok--> ACTIVE
ACTIVE --Admin LOCK--> LOCKED
LOCKED --Admin UNLOCK--> ACTIVE
ACTIVE|LOCKED --Admin DELETE--> DELETED
```

### Registration flow

```text
visitor --submit email/password--> OTP sent (no User)
OTP ok --verify--> User ACTIVE + BUYER + session
OTP fail/abandon --> no User
```

### Email change (signed-in)

```text
ACTIVE --request change--> OTP to new email (Redis)
OTP ok --> email updated
OTP fail --> email unchanged
```

## Indexes

- `User.email` UNIQUE
- `Credential.userId` UNIQUE
- `UserRole(userId, roleId)` UNIQUE
- `RefreshToken(userId)` WHERE revokedAt IS NULL
- `AuditLog(targetUserId, createdAt)`

## Validation Rules (from spec)

| Rule | Enforcement |
|------|-------------|
| Duplicate email on register | 409 before OTP send |
| LOCKED cannot sign in | AuthService |
| Wrong OTP | No User create / no email change |
| Password change needs current password | UsersService |
| New email already used | 409 on OTP request |
| Admin without permission | 403 |
