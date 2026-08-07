# MQ Backend — Tài liệu Kỹ thuật

## Mục lục

| # | Tài liệu | Mô tả |
|---|----------|--------|
| 1 | [architecture.md](./architecture.md) | Kiến trúc tổng quan, module, layer, dependency |
| 2 | [database-design.md](./database-design.md) | Thiết kế CSDL, entity, quan hệ, index |
| 3 | [api-reference.md](./api-reference.md) | Danh sách API endpoint, request/response |
| 4 | [business-rules.md](./business-rules.md) | Quy tắc nghiệp vụ, validation, edge cases |
| 5 | [security.md](./security.md) | Authentication, authorization, RBAC |
| 6 | [deployment.md](./deployment.md) | Triển khai, Docker, env vars, infra |
| 7 | [testing.md](./testing.md) | Test strategy, test cases |

---

## Giới thiệu nhanh

**MQ Backend** là hệ thống API phía server cho nền tảng thương mại điện tử MQ Shopping — hỗ trợ mô hình marketplace multi-seller kết hợp hệ thống MLM (Multi-Level Marketing) và ví điện tử nội bộ.

- **Framework**: NestJS v11 (TypeScript)
- **Database**: PostgreSQL 16 + TypeORM
- **Cache / Queue**: Redis 7 + BullMQ
- **Object Storage**: MinIO (S3-compatible)
- **API Prefix**: `/api/v1`
- **Docs (Swagger)**: `http://localhost:3000/docs`

---

## Khởi chạy nhanh

```bash
# 1. Clone & install
pnpm install

# 2. Khởi động infra (Postgres, Redis, MinIO)
pnpm infra:up

# 3. Chạy dev
pnpm start:dev

# 4. Seed dữ liệu mẫu
pnpm seed:users
pnpm seed:demo
```
