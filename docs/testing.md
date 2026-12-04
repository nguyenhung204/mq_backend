# Testing — MQ Backend

## 1. Tổng quan

| Type | Framework | Command |
|------|-----------|---------|
| Unit Test | Jest + ts-jest | `pnpm test` |
| Watch mode | Jest --watch | `pnpm test:watch` |
| Coverage | Jest --coverage | `pnpm test:cov` |
| E2E Test | Jest + Supertest | `pnpm test:e2e` |
| Debug | Node inspect + Jest | `pnpm test:debug` |

---

## 2. Test Structure

```
src/
├── modules/
│   ├── auth/
│   │   └── auth.service.spec.ts       # Unit test
│   ├── mlm/
│   │   └── mlm-rank-promotion.service.spec.ts
│   ├── commission/
│   │   ├── differential.engine.spec.ts
│   │   └── monthly-commission.job.spec.ts
│   └── ...
test/
├── jest-e2e.json                       # E2E config
└── app.e2e-spec.ts                     # E2E tests
```

---

## 3. Unit Test Strategy

### Nguyên tắc

- Mock tất cả external dependencies (DB, Redis, Mail, Storage)
- Test business logic trong Service layer
- Mỗi module có ít nhất 1 spec file cho service chính
- Sử dụng `@nestjs/testing` để tạo testing module

### Ví dụ Pattern

```typescript
import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { UsersService } from '../users/users.service';

describe('AuthService', () => {
  let service: AuthService;
  let usersService: jest.Mocked<UsersService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsersService,
          useValue: {
            findByEmail: jest.fn(),
            create: jest.fn(),
          },
        },
        // ... other mocked providers
      ],
    }).compile();

    service = module.get(AuthService);
    usersService = module.get(UsersService);
  });

  it('should reject invalid credentials', async () => {
    usersService.findByEmail.mockResolvedValue(null);
    await expect(service.login('bad@email.com', 'pass'))
      .rejects.toThrow();
  });
});
```

---

## 4. Đề xuất Test Cases

### 4.1 Auth Module

| # | Test Case | Priority |
|---|-----------|----------|
| A-01 | Register với email hợp lệ → gửi OTP | High |
| A-02 | Register với email đã tồn tại → reject | High |
| A-03 | Verify OTP đúng → tạo user + set cookies | High |
| A-04 | Verify OTP sai → reject | High |
| A-05 | Verify OTP hết hạn → reject | High |
| A-06 | Login đúng → set cookies | High |
| A-07 | Login sai password → reject | High |
| A-08 | Login user LOCKED → reject | Medium |
| A-09 | Refresh token valid → rotate tokens | High |
| A-10 | Refresh token expired → 401 | High |
| A-11 | Register với referrerCode hợp lệ → set referrerId | Medium |
| A-12 | Register với referrerCode không tồn tại → register ok, referrerId=null | Medium |

### 4.2 Orders Module

| # | Test Case | Priority |
|---|-----------|----------|
| O-01 | Checkout với stock đủ → create order + reserve | High |
| O-02 | Checkout với stock không đủ → INSUFFICIENT_STOCK | High |
| O-03 | Checkout cross-shop items → reject | High |
| O-04 | Duplicate idempotency key → return cached | High |
| O-05 | Cancel PENDING order → release stock | High |
| O-06 | Cancel SHIPPED order → reject | High |
| O-07 | Status CONFIRMED → PACKED → SHIPPED → DELIVERED | High |
| O-08 | Invalid status transition → reject | Medium |
| O-09 | DELIVERED → trigger commission event | High |
| O-10 | Create RMA within 7 days → ok | Medium |
| O-11 | Create RMA after 7 days → RMA_EXPIRED | Medium |

### 4.3 Wallet Module

| # | Test Case | Priority |
|---|-----------|----------|
| W-01 | Credit commission → balance tăng | High |
| W-02 | P2P transfer → sender giảm, receiver tăng | High |
| W-03 | P2P transfer insufficient balance → reject | High |
| W-04 | P2P transfer to self → reject | Medium |
| W-05 | Payout request → freeze amount | High |
| W-06 | Approve payout → complete withdrawal | High |
| W-07 | Reject payout → unfreeze | High |
| W-08 | Wallet PIN required → reject without PIN | Medium |

### 4.4 MLM & Commission Module

| # | Test Case | Priority |
|---|-----------|----------|
| M-01 | Register with referrer → closure table entries created | High |
| M-02 | Referral commission calculation (order subtotal ≥ 2000) | High |
| M-03 | Referral commission skip (order subtotal < 2000) | High |
| M-04 | Commission rate capped at 10% | High |
| M-05 | Team commission differential engine | High |
| M-06 | Order cancel → void pending commission | High |
| M-07 | Rank promotion criteria met → rank up | Medium |
| M-08 | Loyalty bonus after 12 consecutive months (MQ-08, off by default): `loyalty-bonus.db.spec.ts` | - |
| M-09 | Global fund distribution | Low |

### 4.5 Inventory Module

| # | Test Case | Priority |
|---|-----------|----------|
| I-01 | Stock-in slip → available tăng | High |
| I-02 | Reserve stock → available giảm, reserved tăng | High |
| I-03 | Cancel order → reserved giảm, available tăng | High |
| I-04 | Transfer between warehouses → balanced | High |
| I-05 | Concurrent checkout race condition | High |
| I-06 | Stock ledger entries correct | Medium |

---

## 5. E2E Test Strategy

### Môi trường

- Sử dụng test database riêng (env: `DATABASE_URL_TEST`)
- Redis test instance
- Seed data trước mỗi test suite
- Cleanup sau mỗi test

### Ví dụ E2E Flow

```typescript
describe('Order E2E', () => {
  let app: INestApplication;
  let authCookie: string;

  beforeAll(async () => {
    // Create test app, seed data
    // Login as buyer → get auth cookie
  });

  it('full order flow: checkout → confirm → deliver', async () => {
    // 1. Checkout
    const order = await request(app.getHttpServer())
      .post('/api/v1/orders/checkout')
      .set('Cookie', authCookie)
      .set('Idempotency-Key', uuid())
      .send({ items: [...], shippingAddress: {...}, paymentMethod: 'COD' })
      .expect(201);

    // 2. Seller confirms
    await request(app.getHttpServer())
      .patch(`/api/v1/orders/${order.body.data.id}/status`)
      .set('Cookie', sellerCookie)
      .send({ status: 'CONFIRMED' })
      .expect(200);

    // ... continue flow
  });
});
```

---

## 6. Coverage Goals

| Module | Target | Lý do |
|--------|--------|-------|
| Auth | 90%+ | Critical security path |
| Orders (checkout) | 85%+ | Revenue flow |
| Commission engine | 90%+ | Financial accuracy |
| Wallet | 85%+ | Financial accuracy |
| MLM closure | 80%+ | Complex tree logic |
| Others | 70%+ | Standard coverage |

---

## 7. Test Utilities

### Curl Test Scripts

Dự án có sẵn curl scripts cho manual testing:

- `test-mlm-curl.sh` — Test MLM endpoints
- `test-global-fund-curl.sh` — Test global fund commission

### Swagger UI

`http://localhost:3000/docs` — Interactive API testing with cookie auth support.

---

## DB-gated tests (real Postgres)

A few specs run SQL against a real database (audit retention purge, category cycle guard, wash-trading queries). They `describe.skip` unless `TEST_DB_URL` is set; CI sets it from a Postgres service container. Locally:

```bash
docker run -d --rm --name mq-test-pg -e POSTGRES_PASSWORD=p -e POSTGRES_DB=t -p 55432:5432 postgres:16-alpine
TEST_DB_URL=postgres://postgres:p@localhost:55432/t pnpm jest --testPathIgnorePatterns=acceptance.conf
docker rm -f mq-test-pg
```

Use a throwaway database only: these specs create, synchronize and drop tables (`audit_logs`, `categories`, the whole entity schema for the wash-trading spec).
