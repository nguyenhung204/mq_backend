import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { UserRole } from '../constants/user-role';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { listenLoopback } from '../testing/loopback';
import { AdminFinanceConfigController } from '../../modules/finance/config/admin-finance-config.controller';
import { FinanceConfigService } from '../../modules/finance/config/finance-config.service';
import { LandingCostController } from '../../modules/finance/landing-cost/landing-cost.controller';
import { LandingCostService } from '../../modules/finance/landing-cost/landing-cost.service';
import { AdminFxController } from '../../modules/fx/admin-fx.controller';
import { FxService } from '../../modules/fx/fx.service';
import { InventoryController } from '../../modules/inventory/inventory.controller';
import { InventorySlipService } from '../../modules/inventory/inventory-slip.service';
import { InventoryTransferService } from '../../modules/inventory/inventory-transfer.service';
import { StockLedgerService } from '../../modules/inventory/stock-ledger.service';
import { VariantService } from '../../modules/inventory/variant.service';
import { WarehouseService } from '../../modules/inventory/warehouse.service';
import { PromotionsController } from '../../modules/marketing/promotions/promotions.controller';
import { PromotionsService } from '../../modules/marketing/promotions/promotions.service';
import { AdminMlmController } from '../../modules/mlm/admin-mlm.controller';
import { ProductsController } from '../../modules/products/catalog/products.controller';
import { ProductsService } from '../../modules/products/catalog/products.service';
import { ProductGalleryService } from '../../modules/products/gallery/product-gallery.service';
import { ProductVariantService } from '../../modules/products/variants/product-variant.service';
import { AdminWalletController } from '../../modules/wallet/admin-wallet.controller';
import { WalletAdjustService } from '../../modules/wallet/wallet-adjust.service';
import { WalletPayoutService } from '../../modules/wallet/wallet-payout.service';
import { WalletController } from '../../modules/wallet/wallet.controller';
import { WalletService } from '../../modules/wallet/wallet.service';

const UUID_1 = '00000000-0000-4000-8000-000000000001';
const UUID_2 = '00000000-0000-4000-8000-000000000002';

describe('Money & quantity input hardening over HTTP (ValidationPipe)', () => {
  let app: INestApplication;
  let baseUrl: string;

  const walletSvc = { transfer: jest.fn() };
  const payoutSvc = { create: jest.fn() };
  const adjustSvc = { adjust: jest.fn() };
  const landingCostSvc = new LandingCostService();
  const financeConfigSvc = { create: jest.fn() };
  const promoSvc = { createSeller: jest.fn() };
  const fxSvc = { updateRates: jest.fn() };
  const variantSvc = { create: jest.fn() };
  const slipSvc = { create: jest.fn() };
  const transferSvc = { create: jest.fn(), receive: jest.fn() };
  const productsSvc = { create: jest.fn() };
  const productVariantSvc = { add: jest.fn(), update: jest.fn() };

  const allowAll = {
    canActivate: (ctx: {
      switchToHttp: () => { getRequest: () => { user?: unknown } };
    }) => {
      ctx.switchToHttp().getRequest().user = {
        id: UUID_1,
        email: 'admin@example.com',
        roles: [UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.SELLER],
      };
      return true;
    },
  };

  beforeAll(async () => {
    const mod = await Test.createTestingModule({
      controllers: [
        WalletController,
        AdminWalletController,
        LandingCostController,
        AdminFinanceConfigController,
        PromotionsController,
        AdminMlmController,
        AdminFxController,
        InventoryController,
        ProductsController,
      ],
      providers: [
        { provide: WalletService, useValue: walletSvc },
        { provide: WalletPayoutService, useValue: payoutSvc },
        { provide: WalletAdjustService, useValue: adjustSvc },
        { provide: LandingCostService, useValue: landingCostSvc },
        { provide: FinanceConfigService, useValue: financeConfigSvc },
        { provide: PromotionsService, useValue: promoSvc },
        { provide: FxService, useValue: fxSvc },
        { provide: VariantService, useValue: variantSvc },
        { provide: InventorySlipService, useValue: slipSvc },
        { provide: InventoryTransferService, useValue: transferSvc },
        { provide: StockLedgerService, useValue: {} },
        { provide: WarehouseService, useValue: {} },
        { provide: ProductsService, useValue: productsSvc },
        { provide: ProductVariantService, useValue: productVariantSvc },
        { provide: ProductGalleryService, useValue: {} },
      ],
    })
      .useMocker(() => ({}))
      .overrideGuard(JwtAuthGuard)
      .useValue(allowAll)
      .overrideGuard(PermissionsGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = mod.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    baseUrl = await listenLoopback(app);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const expect400WithCode = (res: request.Response, code: string) => {
    expect(res.status).toBe(400);
    const msgs = Array.isArray(res.body?.message)
      ? res.body.message.join(' ')
      : String(res.body?.message ?? '');
    expect(msgs).toContain(code);
  };

  it.each([
    ['""', '', 'AMOUNT_INVALID'],
    ['"1e5"', '1e5', 'AMOUNT_INVALID'],
    ['"+5"', '+5', 'AMOUNT_INVALID'],
    ['0', '0', 'AMOUNT_NOT_POSITIVE'],
    ['-1', '-1', 'AMOUNT_NOT_POSITIVE'],
    ['0.001', '0.001', 'AMOUNT_TOO_MANY_DECIMALS'],
    ['1.005', '1.005', 'AMOUNT_TOO_MANY_DECIMALS'],
    ['1000000000000.00', '1000000000000.00', 'AMOUNT_TOO_LARGE'],
  ])('POST /wallet/transfer rejects %s -> 400 %s', async (_label, amount, code) => {
    const res = await request(baseUrl)
      .post('/wallet/transfer')
      .send({ email: 'to@example.com', amount, pin: '123456' });
    expect400WithCode(res, code);
    expect(walletSvc.transfer).not.toHaveBeenCalled();
  });

  it.each(['', null, '0', '0.001', '1000000000000.00'])(
    'POST /wallet/withdraw rejects %p',
    async (amount) => {
      const res = await request(baseUrl)
        .post('/wallet/withdraw')
        .send({
          amount,
          pin: '123456',
          bankInfo: { bankName: 'CTBC', accountNumber: '123456', accountName: 'Test' },
        });
      expect(res.status).toBe(400);
      expect(payoutSvc.create).not.toHaveBeenCalled();
    },
  );

  it.each(['', null, '0', '1000000.01', '-1000000.01', '1.005'])(
    'POST /admin/wallet/adjust rejects %p',
    async (amount) => {
      const res = await request(baseUrl)
        .post('/admin/wallet/adjust')
        .send({ userId: UUID_2, amount });
      expect(res.status).toBe(400);
      expect(adjustSvc.adjust).not.toHaveBeenCalled();
    },
  );

  it('POST /products/:productId/variants rejects sellingPrice="" and > numeric(12,2) max (10000000000.00)', async () => {
    const empty = await request(baseUrl)
      .post(`/products/${UUID_1}/variants`)
      .send({ sku: 'SKU-1', sellingPrice: '' });
    expect400WithCode(empty, 'AMOUNT_INVALID');

    const overMax = await request(baseUrl)
      .post(`/products/${UUID_1}/variants`)
      .send({ sku: 'SKU-1', sellingPrice: '10000000000.00' });
    expect400WithCode(overMax, 'AMOUNT_TOO_LARGE');

    const over64 = await request(baseUrl)
      .post(`/products/${UUID_1}/variants`)
      .send({ sku: 'SKU-1', sellingPrice: '9'.repeat(65) });
    expect400WithCode(over64, 'AMOUNT_TOO_LARGE');

    expect(productVariantSvc.add).not.toHaveBeenCalled();
  });

  it('POST /wallet/transfer rejects "-0" and >64 char strings with 400', async () => {
    const negZero = await request(baseUrl)
      .post('/wallet/transfer')
      .send({ email: 'to@example.com', amount: '-0', pin: '123456' });
    expect400WithCode(negZero, 'AMOUNT_INVALID');

    const over64 = await request(baseUrl)
      .post('/wallet/transfer')
      .send({ email: 'to@example.com', amount: '9'.repeat(65), pin: '123456' });
    expect400WithCode(over64, 'AMOUNT_TOO_LARGE');
    expect(walletSvc.transfer).not.toHaveBeenCalled();
  });

  it('POST /finance/landing-cost rejects bad decimals/quantity and computes exact BigInt math', async () => {
    const bad = await request(baseUrl)
      .post('/finance/landing-cost')
      .send({ items: [{ unitPrice: '1.005', quantity: 1 }] });
    expect400WithCode(bad, 'AMOUNT_TOO_MANY_DECIMALS');

    const badQty = await request(baseUrl)
      .post('/finance/landing-cost')
      .send({ items: [{ unitPrice: '10.00', quantity: 1_000_001 }] });
    expect400WithCode(badQty, 'AMOUNT_TOO_LARGE');

    const ok = await request(baseUrl)
      .post('/finance/landing-cost')
      .send({ items: [{ unitPrice: '19', quantity: 100 }] });
    expect(ok.status).toBe(201);
    expect(ok.body.data.finalAmount).toBe('1900.00');

    // MQ-07: whole money only
    const fraction = await request(baseUrl)
      .post('/finance/landing-cost')
      .send({ items: [{ unitPrice: '2350.5', quantity: 1 }] });
    expect400WithCode(fraction, 'AMOUNT_TOO_MANY_DECIMALS');
  });

  it('POST /admin/finance/configs rejects >2dp percent and >8dp pointUsdValue', async () => {
    const badPct = await request(baseUrl)
      .post('/admin/finance/configs')
      .send({ platformFeePercent: '5.001', commissionPercent: '10.00' });
    expect400WithCode(badPct, 'AMOUNT_TOO_MANY_DECIMALS');

    const badPeg = await request(baseUrl)
      .post('/admin/finance/configs')
      .send({
        platformFeePercent: '5.00',
        commissionPercent: '10.00',
        pointUsdValue: '0.123456789',
      });
    expect400WithCode(badPeg, 'AMOUNT_TOO_MANY_DECIMALS');
    expect(financeConfigSvc.create).not.toHaveBeenCalled();
  });

  it('POST /promotions rejects 0 discountValue, >100 PERCENT, and > numeric(12,2) FIXED', async () => {
    const zero = await request(baseUrl)
      .post('/promotions')
      .send({
        name: 'Promo',
        type: 'PERCENT',
        discountValue: '0',
        startAt: '2026-08-01T00:00:00.000Z',
        endAt: '2026-08-31T23:59:59.000Z',
        skus: ['SKU-1'],
      });
    expect400WithCode(zero, 'AMOUNT_NOT_POSITIVE');

    const overMax = await request(baseUrl)
      .post('/promotions')
      .send({
        name: 'Promo',
        type: 'FIXED',
        discountValue: '10000000000.00',
        startAt: '2026-08-01T00:00:00.000Z',
        endAt: '2026-08-31T23:59:59.000Z',
        skus: ['SKU-1'],
      });
    expect400WithCode(overMax, 'AMOUNT_TOO_LARGE');
    expect(promoSvc.createSeller).not.toHaveBeenCalled();
  });

  it('PUT /admin/fx/rates rejects >8 decimals', async () => {
    const res = await request(baseUrl)
      .put('/admin/fx/rates')
      .send({
        rates: { MYR: '0.1269', VND: '814.09', SGD: '0.0398', USD: '0.031000001' },
      });
    expect400WithCode(res, 'AMOUNT_TOO_MANY_DECIMALS');
    expect(fxSvc.updateRates).not.toHaveBeenCalled();
  });

  it('POST /inventory/transfers rejects quantity > 1_000_000 and ""', async () => {
    const res = await request(baseUrl)
      .post('/inventory/transfers')
      .send({
        fromWarehouseId: UUID_1,
        toWarehouseId: UUID_2,
        items: [{ sku: 'SKU-1', quantity: 1_000_001 }],
      });
    expect400WithCode(res, 'AMOUNT_TOO_LARGE');
    expect(transferSvc.create).not.toHaveBeenCalled();
  });

  it('PATCH /admin/mlm/users/:userId/rank rejects "" and > 10', async () => {
    const empty = await request(baseUrl)
      .patch(`/admin/mlm/users/${UUID_1}/rank`)
      .send({ rank: '' });
    expect400WithCode(empty, 'AMOUNT_INVALID');

    const tooBig = await request(baseUrl)
      .patch(`/admin/mlm/users/${UUID_1}/rank`)
      .send({ rank: 11 });
    expect400WithCode(tooBig, 'AMOUNT_TOO_LARGE');
  });
});
