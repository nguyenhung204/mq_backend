# MQ Backend

REST API server cho nền tảng thương mại điện tử **MQ Shopping** — marketplace multi-seller kết hợp hệ thống MLM (Multi-Level Marketing) và ví điện tử nội bộ.

## Tech Stack

| Layer | Công nghệ |
|-------|-----------|
| Framework | NestJS 11 (TypeScript) |
| Database | PostgreSQL 16 + TypeORM |
| Cache / Queue | Redis 7 + BullMQ |
| Object Storage | MinIO (S3-compatible) |
| Auth | JWT Cookie (httpOnly) + Argon2 |
| Mail | Resend API |
| Docs | Swagger (`/docs`) |

## Modules

| Module | Mô tả |
|--------|--------|
| Auth | Đăng ký, đăng nhập, OTP, JWT refresh |
| Users | Profile, avatar, staff management, DSAR |
| Shops | Shop onboarding, approval, storefront |
| Products | Catalog, danh mục, gallery, variants |
| Inventory | Kho, tồn kho, phiếu xuất/nhập, chuyển kho |
| Orders | Checkout, shipping flow, cancel, RMA, settlement |
| Finance | Phí sàn, seller payout |
| MLM | Cây MLM (closure table), rank, promotion |
| Commission | Hoa hồng referral / team / global / loyalty |
| Wallet | Ví nội bộ, P2P transfer, rút tiền |
| Marketing | Banner, promotions, assets |
| Reviews | Đánh giá sản phẩm |
| Notifications | Real-time (SSE) |
| Audit | Nhật ký hành động |
| Backups | Backup / restore DB |
| RBAC Admin | Permission override |

## Khởi chạy nhanh

```bash
# 1. Install
pnpm install

# 2. Khởi động infra (Postgres, Redis, MinIO)
pnpm infra:up

# 3. Copy env
cp .env.example .env
# Edit DATABASE_URL, JWT secrets, etc.

# 4. Seed dữ liệu
pnpm seed:users
pnpm seed:demo

# 5. Chạy dev
pnpm start:dev
# → http://localhost:3000
# → Swagger: http://localhost:3000/docs
```

## Scripts

| Script | Mô tả |
|--------|--------|
| `pnpm start:dev` | Dev mode (watch) |
| `pnpm start:prod` | Production mode |
| `pnpm build` | Build TypeScript → dist/ |
| `pnpm test` | Unit tests (Jest) |
| `pnpm test:e2e` | E2E tests |
| `pnpm test:cov` | Coverage report |
| `pnpm infra:up` | Start Postgres + Redis + MinIO |
| `pnpm infra:down` | Stop infra containers |
| `pnpm seed:users` | Seed admin & demo users |
| `pnpm seed:demo` | Seed demo data |
| `pnpm db:sync` | Sync DB schema (dev only) |

## API

- **Base URL**: `/api/v1`
- **Auth**: Cookie-based JWT (httpOnly, SameSite=Lax)
- **Rate Limit**: 100 req/60s (global), custom per-endpoint
- **Response Format**: `{ statusCode, data, meta? }`

## Docker

```bash
# Build & run toàn bộ stack
docker compose up --build

# Hoặc chỉ build image
docker build -t mq-backend .
```

## Tài liệu chi tiết

| Tài liệu | Nội dung |
|-----------|----------|
| [docs/architecture.md](docs/architecture.md) | Kiến trúc, modules, layers |
| [docs/database-design.md](docs/database-design.md) | ERD, entities, indexes |
| [docs/api-reference.md](docs/api-reference.md) | Danh sách API endpoints |
| [docs/business-rules.md](docs/business-rules.md) | Quy tắc nghiệp vụ, validation |
| [docs/security.md](docs/security.md) | Auth, RBAC, encryption |
| [docs/deployment.md](docs/deployment.md) | Docker, env vars, production |
| [docs/testing.md](docs/testing.md) | Test strategy, test cases |

## Cấu trúc thư mục

```
src/
├── main.ts              # Bootstrap, Swagger, CORS
├── app.module.ts        # Root module
├── config/              # Environment configuration
├── common/              # Guards, interceptors, decorators, RBAC
├── infra/               # Redis, Mail, Storage, Logging
├── modules/             # 18 domain modules
└── database/            # Migrations, seed scripts
```

## License

Private — All rights reserved.
