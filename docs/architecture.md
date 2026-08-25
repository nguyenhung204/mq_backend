# Kiến trúc Hệ thống — MQ Backend

## 1. Tổng quan

MQ Backend là một monolithic NestJS application phục vụ nền tảng e-commerce marketplace kết hợp MLM. Hệ thống được thiết kế theo kiến trúc **modular monolith** — mỗi domain nghiệp vụ là một NestJS module riêng biệt, giao tiếp qua event hoặc service injection.

### Mục tiêu kiến trúc

- Tách biệt domain nghiệp vụ thành các module độc lập
- Hỗ trợ horizontal scaling qua stateless design (JWT cookie, Redis session)
- Event-driven cho side-effects (notification, commission, audit)
- Khả năng tách microservice trong tương lai mà không thay đổi API contract

---

## 2. High-level Architecture

```mermaid
graph TB
    subgraph Client
        FE[mq-shop<br>Next.js 16]
    end

    subgraph Backend["MQ Backend (NestJS)"]
        direction TB
        GW[Global Middleware<br>CORS, Cookie, Throttle, Validation]
        
        subgraph Modules
            AUTH[Auth Module]
            USER[Users Module]
            SHOP[Shops Module]
            PROD[Products Module]
            INV[Inventory Module]
            ORD[Orders Module]
            FIN[Finance Module]
            MLM[MLM Module]
            COM[Commission Module]
            WAL[Wallet Module]
            MKT[Marketing Module]
            REV[Reviews Module]
            NOTIF[Notifications Module]
            AUDIT[Audit Module]
            BACKUP[Backups Module]
            RBAC[RBAC Admin Module]
            DASH_A[Admin Dashboard]
            DASH_S[Seller Dashboard]
        end

        subgraph Infra
            MAIL[Mail Service<br>Resend]
            STORAGE[Storage Service<br>MinIO/S3]
            REDIS_SVC[Redis Service]
            LOG[Logging<br>Pino]
        end
    end

    subgraph External
        PG[(PostgreSQL 16)]
        RD[(Redis 7)]
        MIO[(MinIO)]
    end

    FE -->|HTTP + Cookie| GW
    GW --> Modules
    Modules --> Infra
    Infra --> PG
    Infra --> RD
    Infra --> MIO
```

---

## 3. Layer Architecture

Mỗi module tuân theo cấu trúc layer sau:

```mermaid
graph LR
    Controller --> Service
    Service --> Repository/TypeORM
    Service --> EventEmitter
    Service --> InfraServices[Mail/Storage/Redis]
    EventEmitter --> Listeners
    Listeners --> Service2[Other Services]
```

| Layer | Trách nhiệm |
|-------|-------------|
| **Controller** | Nhận request, validate DTO, phân quyền, trả response |
| **Service** | Business logic, orchestration |
| **Repository** | Data access (TypeORM EntityManager hoặc custom repository) |
| **Entity** | ORM mapping, column definition |
| **DTO** | Request/Response schema, validation rules (class-validator) |
| **Listener** | Handle domain events (side-effects) |
| **Job** | Background processing via BullMQ |

---

## 4. Module Dependency Map

```mermaid
graph TD
    AUTH --> USER
    SHOP --> USER
    SHOP --> AUTH
    PROD --> SHOP
    INV --> PROD
    INV --> SHOP
    ORD --> INV
    ORD --> SHOP
    ORD --> USER
    FIN --> ORD
    FIN --> SHOP
    MLM --> USER
    COM --> MLM
    COM --> ORD
    WAL --> USER
    WAL --> MLM
    MKT --> SHOP
    REV --> ORD
    REV --> PROD
    NOTIF --> USER
    AUDIT -.->|logs all| Modules
```

---

## 5. Danh sách Module

| Module | Mô tả | Entities chính |
|--------|--------|---------------|
| `AuthModule` | Đăng ký, đăng nhập, OTP, JWT, refresh token | — |
| `UsersModule` | Quản lý user, avatar, staff, DSAR | `User`, `DsarRequest` |
| `ShopsModule` | Tạo/duyệt shop, branding, storefront | `Shop` |
| `ProductsModule` | CRUD sản phẩm, danh mục, gallery, variants | `Product`, `Category` |
| `InventoryModule` | Kho, tồn kho, phiếu xuất/nhập, chuyển kho | `Warehouse`, `WarehouseInventory`, `Variant`, `InventorySlip`, `StockLedger` |
| `OrdersModule` | Checkout, shipping flow, cancel, RMA, settlement | `Order`, `OrderItem`, `OrderStatusHistory`, `RmaRequest`, `SellerSettlement` |
| `FinanceModule` | Config phí, payout seller, báo cáo | `FinanceConfig`, `SellerPayout`, `SellerPayoutItem` |
| `MlmModule` | Cây MLM (closure table), rank config, promotion | `MlmClosure`, `MlmRankConfig`, `MlmRankPromotionRule` |
| `CommissionModule` | Tính hoa hồng referral/team/global/loyalty | `CommissionLedger`, `MonthlyVolumeSnapshot` |
| `WalletModule` | Ví nội bộ, giao dịch, rút tiền | `Wallet`, `WalletTransaction`, `PayoutRequest` |
| `MarketingModule` | Banner, promotion, marketing assets | `Promotion`, `Banner`, `MarketingFolder`, `MarketingAsset` |
| `ReviewsModule` | Đánh giá sản phẩm, trả lời | `ProductReview`, `ProductReviewReply` |
| `NotificationsModule` | Real-time notification (SSE/polling); catalog + Admin compose | `Notification`, `NotificationTarget`, `NotificationUser` |
| `AuditModule` | Ghi log hành động quan trọng | `AuditLog` |
| `BackupsModule` | Backup/restore database | `Backup` |
| `RbacAdminModule` | Quản lý permission override | `RbacPermissionOverride` |
| `AdminDashboardModule` | Dashboard thống kê cho admin | — |
| `SellerDashboardModule` | Dashboard thống kê cho seller | — |

---

## 6. Infrastructure Services

| Service | Công nghệ | Vai trò |
|---------|-----------|---------|
| **Redis** | ioredis | Cache, OTP store, idempotency, session blacklist |
| **BullMQ** | bullmq | Background jobs (commission calc, rank promotion, backup) |
| **Mail** | Resend API | Gửi email OTP, notification |
| **Storage** | AWS SDK S3 (MinIO) | Upload ảnh product, avatar, marketing assets |
| **Logging** | Pino + nestjs-pino | Structured JSON logging |
| **Scheduler** | @nestjs/schedule | Cron jobs (monthly commission, rank reconcile) |
| **Event** | @nestjs/event-emitter | Domain events in-process |

---

## 7. Cross-cutting Concerns

### 7.1 Global Interceptors (theo thứ tự thực thi)

| # | Interceptor | Vai trò |
|---|-------------|---------|
| 1 | `RequestContextInterceptor` | Gắn request context (user, traceId) |
| 2 | `IdempotencyInterceptor` | Cache response cho idempotent requests |
| 3 | `MaintenanceWritesInterceptor` | Block writes khi maintenance mode |
| 4 | `ResponseInterceptor` | Wrap response thành envelope `{ statusCode, data, meta }` |

### 7.2 Global Guards

| Guard | Vai trò |
|-------|---------|
| `ThrottlerGuard` | Rate limiting (100 req/60s default) |

### 7.3 Global Filters

| Filter | Vai trò |
|--------|---------|
| `AllExceptionsFilter` | Catch tất cả exception, format error response |

### 7.4 Global Pipes

| Pipe | Vai trò |
|------|---------|
| `ValidationPipe` | whitelist + transform + forbidNonWhitelisted |

---

## 8. Design Decisions & Trade-offs

| Quyết định | Lý do | Trade-off |
|------------|-------|-----------|
| Modular Monolith | Đơn giản deploy, dễ refactor; team nhỏ | Không scale module độc lập |
| TypeORM sync mode (dev) | Nhanh cho dev, không cần migration file | Production phải tắt, dùng migrations |
| Cookie-based JWT | Tránh XSS (httpOnly), refresh tự động | Cần CORS credentials, SameSite config |
| Event-driven side-effects | Decouple business logic khỏi notification/audit | Eventual consistency, khó debug |
| BullMQ cho heavy jobs | Không block request, retry built-in | Cần Redis, thêm infra |
| Closure Table cho MLM | Query ancestor/descendant nhanh (O(1) lookup) | Insert chậm hơn adjacency list |

---

## 9. Sequence Diagram — Checkout Flow

```mermaid
sequenceDiagram
    participant B as Buyer (FE)
    participant API as Backend API
    participant INV as InventoryModule
    participant ORD as OrdersModule
    participant EVT as EventEmitter
    participant COM as CommissionModule
    participant WAL as WalletModule
    participant NOTIF as NotificationsModule

    B->>API: POST /api/v1/orders/checkout
    API->>API: Validate DTO, check idempotency
    API->>INV: Reserve stock (reserved += qty)
    INV-->>API: Stock reserved
    API->>ORD: Create Order + OrderItems
    ORD-->>API: Order created (status=PENDING/PAID)
    API->>EVT: emit('order.created', order)
    EVT->>NOTIF: NotificationCenter.dispatch (catalog targets)
    API-->>B: 201 { order }

    Note over B,API: Seller confirms → ships → delivered

    B->>API: (Delivered event)
    API->>EVT: emit('order.delivered', order)
    EVT->>COM: Calculate referral commission
    COM->>WAL: Credit commission to referrer wallet
    EVT->>NOTIF: Notify buyer & seller
```

---

## 10. Folder Structure

```
src/
├── main.ts                    # Bootstrap, Swagger, CORS
├── app.module.ts              # Root module — import all
├── config/
│   └── configuration.ts       # Env-based configuration
├── common/
│   ├── constants/             # Enums, magic values
│   ├── decorators/            # @CurrentUser, @RequirePermissions, @Idempotent
│   ├── dto/                   # Shared DTOs
│   ├── errors/                # Domain exceptions
│   ├── filters/               # AllExceptionsFilter
│   ├── guards/                # JwtAuthGuard, PermissionsGuard
│   ├── idempotency/           # Idempotency logic
│   ├── interceptors/          # Response, Context, Maintenance
│   ├── pagination/            # Pagination helpers
│   └── rbac/                  # RBAC service (role→permission matrix)
├── infra/
│   ├── logging/               # Pino config, AuditLog entity
│   ├── mail/                  # Resend mail service
│   ├── redis/                 # Redis module & service
│   └── storage/               # S3/MinIO upload service
├── modules/
│   ├── auth/                  # Register, Login, OTP, JWT
│   ├── users/                 # User CRUD, staff, DSAR
│   ├── shops/                 # Shop onboarding, storefront
│   ├── products/              # Catalog, listing, gallery, variants
│   ├── inventory/             # Warehouse, stock, slip, transfer
│   ├── orders/                # Checkout, status, cancel, RMA, settlement
│   ├── finance/               # Fee config, seller payout
│   ├── mlm/                   # MLM tree, rank, promotion
│   ├── commission/            # Commission calculation engine
│   ├── wallet/                # Wallet, transactions, payout
│   ├── marketing/             # Banner, promotion, assets
│   ├── reviews/               # Product reviews
│   ├── notifications/         # Center.dispatch/send, inbox by target, Admin compose
│   ├── audit/                 # Audit log viewer
│   ├── backups/               # DB backup/restore
│   ├── admin-dashboard/       # Admin statistics
│   ├── seller-dashboard/      # Seller statistics
│   └── rbac-admin/            # Permission override management
├── database/
│   ├── migrations/            # TypeORM migrations
│   ├── seed-users.ts          # Seed script
│   └── seed-demo.ts           # Demo data script
└── test/                      # E2E tests
```
