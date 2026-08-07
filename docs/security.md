# Security — MQ Backend

## 1. Authentication

### 1.1 JWT Cookie-based Authentication

```mermaid
sequenceDiagram
    participant Client as Browser
    participant API as Backend
    participant Redis as Redis

    Client->>API: POST /auth/login {email, password}
    API->>API: Verify password (Argon2)
    API->>API: Generate access_token (15min) + refresh_token (7d)
    API->>Redis: Store refresh_token hash
    API-->>Client: Set-Cookie: access_token (httpOnly, SameSite=Lax)
    API-->>Client: Set-Cookie: refresh_token (httpOnly, SameSite=Lax, path=/auth/refresh)
    
    Client->>API: GET /api/v1/users/me (cookie auto-sent)
    API->>API: Verify access_token from cookie
    API-->>Client: 200 {user data}

    Note over Client,API: access_token expired (15min)

    Client->>API: POST /auth/refresh (refresh_token cookie)
    API->>Redis: Validate + rotate refresh_token
    API-->>Client: New access_token + refresh_token cookies
```

### 1.2 Token Configuration

| Parameter | Default | Env Var |
|-----------|---------|---------|
| Access Token TTL | 900s (15 min) | `JWT_ACCESS_TTL_SECONDS` |
| Refresh Token TTL | 604800s (7 days) | `JWT_REFRESH_TTL_SECONDS` |
| Access Secret | — | `JWT_ACCESS_SECRET` |
| Refresh Secret | — | `JWT_REFRESH_SECRET` |

### 1.3 Password Security

- **Algorithm**: Argon2id (via `argon2` package)
- **Minimum length**: 8 characters
- **Requirements**: uppercase + lowercase + number
- **Storage**: Only hash stored, never plaintext

### 1.4 OTP Security

- **TTL**: 10 minutes (configurable via `OTP_TTL_MINUTES`)
- **Storage**: Redis with TTL auto-expire
- **Rate limit**: 5 requests/60s (register), 3 requests/60s (resend)
- **Length**: 6 digits
- **Dev mode**: `OTP_LOG_PLAINTEXT=1` logs OTP to console (NEVER in production)

---

## 2. Authorization — RBAC

### 2.1 Role Hierarchy

```mermaid
graph TD
    SA[SUPER_ADMIN] --> ADMIN
    ADMIN --> SELLER
    ADMIN --> WAREHOUSE
    ADMIN --> CS
    ADMIN --> ACCOUNTANT
    SELLER --> BUYER
    BUYER --> GUEST
```

### 2.2 Roles

| Role | Mô tả | Scope |
|------|--------|-------|
| GUEST | Chưa đăng nhập | Public endpoints only |
| BUYER | Đã đăng ký | Mua hàng, đánh giá |
| SELLER | Chủ shop | Quản lý shop + products |
| WAREHOUSE | Nhân viên kho | Quản lý tồn kho (1 shop) |
| CS | Nhân viên CSKH | Xử lý khiếu nại (1 shop) |
| ACCOUNTANT | Kế toán | Xem tài chính (1 shop) |
| ADMIN | Quản trị viên | Quản lý toàn hệ thống |
| SUPER_ADMIN | Super Admin | Full access + role assignment |

### 2.3 Permission Matrix (Trích lọc)

| Permission | BUYER | SELLER | WAREHOUSE | CS | ADMIN | SUPER_ADMIN |
|-----------|-------|--------|-----------|-------|-------|-------------|
| VIEW_PROFILE | SELF | SELF | SELF | SELF | ALL | ALL |
| CREATE_ORDER | ✓ | ✓ | — | — | — | ✓ |
| CREATE_PRODUCT | — | SHOP | — | — | ALL | ALL |
| VIEW_INVENTORY | — | SHOP | SHOP | — | ALL | ALL |
| UPDATE_ORDER | — | SHOP | — | — | ALL | ALL |
| APPROVE_SELLER | — | — | — | — | ✓ | ✓ |
| CONFIG_MLM | — | — | — | — | ✓ | ✓ |
| ASSIGN_ROLES | — | — | — | — | — | ✓ |

### 2.4 Permission Enforcement

```typescript
// Controller level
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(Permission.CREATE_ORDER)
```

- `JwtAuthGuard`: Extracts user from cookie JWT
- `PermissionsGuard`: Checks user.roles against required permissions via `RbacService`
- Scope-aware: SHOP scope checks `user.shopId === resource.shopId`

### 2.5 RBAC Permission Override

- `RbacPermissionOverride` entity cho phép admin override permission per-role
- Dùng cho trường hợp cần tạm thời grant/revoke permission
- Mọi override đều ghi audit log

---

## 3. Rate Limiting

| Scope | Limit | Window |
|-------|-------|--------|
| Global (default) | 100 requests | 60 seconds |
| `/auth/register` | 5 requests | 60 seconds |
| `/auth/register/resend-otp` | 3 requests | 60 seconds |
| `/auth/forgot-password/request-otp` | 5 requests | 60 seconds |

**Implementation**: `@nestjs/throttler` (ThrottlerGuard global)

---

## 4. Idempotency

- Áp dụng cho: checkout, financial transactions
- Header: `Idempotency-Key: <uuid-v4>`
- Storage: Redis (TTL 24h)
- Logic:
  1. Hash(key + body) → check Redis
  2. Nếu có → trả cached response
  3. Nếu không → execute, cache result
  4. Cùng key + khác body → 409 Conflict

---

## 5. Input Validation

### Global Pipe

```typescript
app.useGlobalPipes(new ValidationPipe({
  whitelist: true,           // Strip unknown fields
  forbidNonWhitelisted: true, // Reject unknown fields
  transform: true,           // Auto-transform types
}));
```

### Validation Stack

| Layer | Tool | Vai trò |
|-------|------|---------|
| DTO | class-validator | Declarative validation |
| Transform | class-transformer | Type coercion |
| Pipe | ParseUUIDPipe | UUID param validation |
| Service | Custom checks | Business rule validation |

---

## 6. CORS

```typescript
app.enableCors({
  origin: config.get<string[]>('corsOrigins'), // Whitelist
  credentials: true, // Allow cookies
});
```

- Default dev: `http://localhost:3001`
- Production: Set `CORS_ORIGINS` env var (comma-separated)

---

## 7. Cookie Security

| Attribute | Value | Mục đích |
|-----------|-------|----------|
| httpOnly | true | Chống XSS |
| secure | true (prod) | HTTPS only |
| sameSite | Lax | Chống CSRF |
| path (refresh) | /api/v1/auth/refresh | Giới hạn scope |

---

## 8. Audit Logging

### Những gì được ghi log

- Tất cả thay đổi role/permission
- Login/logout events
- Financial operations (commission, payout, adjust)
- Order status changes
- Admin actions (approve/reject/suspend)
- DSAR requests

### AuditLog Entity

| Field | Mô tả |
|-------|--------|
| action | Hành động (CREATE/UPDATE/DELETE) |
| entity | Entity bị ảnh hưởng |
| entity_id | ID entity |
| actor_id | User thực hiện |
| changes | JSONB diff (old vs new) |
| ip_address | IP request |
| created_at | Timestamp |

---

## 9. Data Protection

### DSAR (Data Subject Access Request)

- User có thể yêu cầu xem/xóa dữ liệu cá nhân
- Admin xử lý DSAR requests
- Soft-delete: data anonymized, không xóa vĩnh viễn
- Đáp ứng GDPR-like requirements

### Sensitive Data Handling

| Data | Xử lý |
|------|--------|
| Password | Argon2id hash, never stored plain |
| Wallet PIN | Argon2id hash |
| Finance secrets | AES-256-GCM encryption |
| OTP | Redis store with TTL, auto-expire |
| Refresh token | Hash stored, rotated on use |

---

## 10. Security Headers & Middleware

| Concern | Giải pháp |
|---------|-----------|
| XSS | httpOnly cookies, CSP (frontend) |
| CSRF | SameSite=Lax cookies |
| Injection | Parameterized queries (TypeORM) |
| Rate limit | ThrottlerGuard |
| DoS | Throttle + request size limit |
| File upload | Multer with size/type validation |
| Path traversal | MinIO bucket isolation |

---

## 11. Maintenance Mode

- `MaintenanceWritesInterceptor`: Block mọi POST/PUT/PATCH/DELETE khi maintenance
- Chỉ GET requests được phép
- Kích hoạt qua Redis flag hoặc env var
- Trả 503 Service Unavailable

---

## 12. Encryption

### Finance Encryption

- **Algorithm**: AES-256-GCM
- **Key**: 32-byte hex string via `FINANCE_ENCRYPTION_KEY`
- **Usage**: Mã hóa bank details, payment credentials
- **Warning**: Dev fallback key is insecure — MUST set in production

---

## 13. Checklist Security Production

| # | Item | Status |
|---|------|--------|
| 1 | Set `JWT_ACCESS_SECRET` (random 256-bit) | Required |
| 2 | Set `JWT_REFRESH_SECRET` (random 256-bit) | Required |
| 3 | Set `FINANCE_ENCRYPTION_KEY` (random 32-byte hex) | Required |
| 4 | Set `COOKIE_SECURE=true` | Required |
| 5 | Set `CORS_ORIGINS` to production domain | Required |
| 6 | Set `OTP_LOG_PLAINTEXT=0` | Required |
| 7 | Set `TYPEORM_SYNC=false` | Required |
| 8 | Set `LOG_LEVEL=warn` or `error` | Recommended |
| 9 | Enable HTTPS (reverse proxy) | Required |
| 10 | Set strong `POSTGRES_PASSWORD` | Required |
| 11 | Set strong `MINIO_ROOT_PASSWORD` | Required |
| 12 | Restrict Postgres to internal network | Required |
