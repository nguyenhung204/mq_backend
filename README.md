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
pnpm seed:fx
pnpm seed:demo
pnpm seed:mock-products

# 5. Chạy dev
pnpm start:dev
# → http://localhost:3005
# → Swagger: http://localhost:3005/docs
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
| `pnpm seed:fx` | Seed tỷ giá ngoại tệ công khai (TWD, VND, USD, SGD, MYR) |
| `pnpm seed:demo` | Seed demo data MLM, ví, đơn hàng cơ bản |
| `pnpm seed:mock-products` | Seed / Upsert bộ sản phẩm đa dạng cho toàn bộ 5 thị trường (TW, VN, US, SG, MY) |
| `pnpm seed:mock-products --reset` | Dọn dẹp và reset lại toàn bộ sản phẩm mock test (Chặn chạy trên production) |
| `pnpm db:sync` | Sync DB schema (dev only) |

## Quản lý Seed dữ liệu & Lưu ý khi lên Production

Hệ thống cung cấp các lệnh seed chuyên biệt phục vụ các môi trường khác nhau:

### 1. Seed danh mục sản phẩm đa thị trường (`seed:mock-products`)
- **Lệnh cập nhật/bổ sung (An toàn, Idempotent):**
  ```bash
  pnpm seed:mock-products
  ```
  - **Cơ chế:** Kiểm tra sản phẩm theo SKU và tiêu đề; nếu đã tồn tại thì chỉ cập nhật thông tin và `countryCodes`, nếu chưa có thì tạo mới.
  - **Mức độ an toàn:** **Tuyệt đối an toàn**. Không xóa dữ liệu người dùng, không ảnh hưởng đơn hàng, không can thiệp cây hoa hồng MLM. Có thể chạy nhiều lần mà không tạo bản ghi trùng lặp.
  - **Dữ liệu được tạo:** 117 sản phẩm phong phú bao phủ đầy đủ 5 thị trường:
    - Đài Loan (`TW` / `zh-TW` / `TWD`): 53 sản phẩm (16 đặc thù + 37 flagship).
    - Việt Nam (`VN` / `vi` / `VND`): 75 sản phẩm (16 đặc thù + 37 flagship + demo).
    - Hoa Kỳ (`US` / `en` / `USD`): 53 sản phẩm (16 đặc thù + 37 flagship).
    - Singapore (`SG` / `en` / `SGD`): 53 sản phẩm (16 đặc thù + 37 flagship).
    - Malaysia (`MY` / `en` / `MYR`): 53 sản phẩm (16 đặc thù + 37 flagship).

- **Lệnh dọn dẹp và reset sản phẩm mock (`--reset`):**
  ```bash
  pnpm seed:mock-products --reset
  ```
  - **Mục đích:** Xóa toàn bộ sản phẩm mock test và tồn kho liên quan để chuẩn bị dữ liệu mới trong môi trường Staging/Dev.
  - **Bảo vệ Production:** Script được trang bị sẵn **Security Guard** tự động kiểm tra `NODE_ENV`. Nếu phát hiện `NODE_ENV=production`, script sẽ lập tức dừng và quăng lỗi (`SECURITY GUARD: Refusing to reset mock products in production environment!`).

### 2. Quy trình Seed chuẩn khi Deploy Production
Khi đưa ứng dụng lên máy chủ Production, thực hiện lần lượt:
```bash
# Bước 1: Khởi tạo tài khoản Super Admin & cấu hình cơ bản
pnpm seed:users

# Bước 2: Khởi tạo bảng tỷ giá tiền tệ thực tế
pnpm seed:fx

# Bước 3 (Tùy chọn): Nếu triển khai bản Staging/Demo có catalog sản phẩm mẫu:
pnpm seed:mock-products

# LƯU Ý QUAN TRỌNG:
# KHÔNG BAO GIỜ chạy các lệnh sau trên Production thật:
# - KHÔNG chạy `pnpm seed:mock-products --reset` (đã có guard chặn tự động)
# - KHÔNG chạy `pnpm seed:demo` (vì lệnh này sẽ truncate và tạo dữ liệu test MLM)
# - KHÔNG bật `TYPEORM_SYNC=true` trong .env
```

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
