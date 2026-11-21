import 'dotenv/config';
import * as argon2 from 'argon2';
import { createCipheriv, randomBytes } from 'crypto';
import { DataSource, Repository } from 'typeorm';
import { BannerLang } from '../common/constants/banner-lang';
import { FinanceConfigStatus } from '../common/constants/finance-config-status';
import { InventorySlipStatus } from '../common/constants/inventory-slip-status';
import { InventorySlipType } from '../common/constants/inventory-slip-type';
import { InventoryTransferStatus } from '../common/constants/inventory-transfer-status';
import { RMA_WINDOW_DAYS } from '../common/constants/order.constants';
import { OrderStatus } from '../common/constants/order-status';
import { PaymentMethod } from '../common/constants/payment-method';
import { PayoutStatus } from '../common/constants/payout-status';
import { ProductStatus } from '../common/constants/product-status';
import { PromotionScope } from '../common/constants/promotion-scope';
import { PromotionStatus } from '../common/constants/promotion-status';
import { PromotionType } from '../common/constants/promotion-type';
import { RmaStatus } from '../common/constants/rma-status';
import { ReviewStatus } from '../common/constants/review-status';
import { SettlementStatus } from '../common/constants/settlement-status';
import { ShopStatus } from '../common/constants/shop-status';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import {
  WALLET_CURRENCY_PTS,
  WalletTxDirection,
  WalletTxReason,
} from '../common/constants/wallet.constants';
import {
  CommissionLedgerStatus,
  CommissionType,
  isCommissionPayoutHeld,
  REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
} from '../common/constants/commission.constants';
import { FX_SEED_RATES } from '../common/constants/currency.constants';
import { resolveReferralRate } from '../modules/commission/differential.engine';
import {
  convertCommissionTwdToPoints,
  POINT_USD_VALUE,
} from '../modules/commission/points-conversion';
import { CommissionLedger } from '../modules/commission/entities/commission-ledger.entity';
import { CommissionPeriodMark } from '../modules/commission/entities/commission-period-mark.entity';
import { MonthlyVolumeSnapshot } from '../modules/commission/entities/monthly-volume-snapshot.entity';
import { FinanceConfig } from '../modules/finance/entities/finance-config.entity';
import { PlatformFeePeriodMark } from '../modules/finance/entities/platform-fee-period-mark.entity';
import { FxRate } from '../modules/fx/entities/fx-rate.entity';
import { SellerPayoutItem } from '../modules/finance/entities/seller-payout-item.entity';
import { SellerPayout } from '../modules/finance/entities/seller-payout.entity';
import { InventorySlipItem } from '../modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from '../modules/inventory/entities/inventory-slip.entity';
import { InventoryTransfer } from '../modules/inventory/entities/inventory-transfer.entity';
import { InventoryTransferItem } from '../modules/inventory/entities/inventory-transfer-item.entity';
import { StockLedger } from '../modules/inventory/entities/stock-ledger.entity';
import { Variant } from '../modules/inventory/entities/variant.entity';
import { Warehouse } from '../modules/inventory/entities/warehouse.entity';
import { WarehouseInventory } from '../modules/inventory/entities/warehouse-inventory.entity';
import { Banner } from '../modules/marketing/entities/banner.entity';
import { MarketingAsset } from '../modules/marketing/entities/marketing-asset.entity';
import { MarketingFolder } from '../modules/marketing/entities/marketing-folder.entity';
import { Promotion } from '../modules/marketing/entities/promotion.entity';
import { MlmClosure } from '../modules/mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../modules/mlm/entities/mlm-rank-config.entity';
import { DEFAULT_RANK_CONFIGS } from '../modules/mlm/mlm-rank-config.service';
import { OrderItem } from '../modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from '../modules/orders/entities/order-status-history.entity';
import { Order } from '../modules/orders/entities/order.entity';
import { OrderProofFile } from '../modules/orders/entities/order-proof-file.entity';
import { RmaRequest } from '../modules/orders/entities/rma-request.entity';
import { SellerSettlement } from '../modules/orders/entities/seller-settlement.entity';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { ProductReview } from '../modules/reviews/entities/product-review.entity';
import { ProductReviewReply } from '../modules/reviews/entities/product-review-reply.entity';
import { Shop } from '../modules/shops/entities/shop.entity';
import { DsarRequest, DsarRequestSource, DsarRequestStatus } from '../modules/users/entities/dsar-request.entity';
import { User } from '../modules/users/entities/user.entity';
import { PayoutRequest } from '../modules/wallet/entities/payout-request.entity';
import { WalletTransaction } from '../modules/wallet/entities/wallet-transaction.entity';
import { Wallet } from '../modules/wallet/entities/wallet.entity';
import { AuditLog } from '../infra/logging/audit-log.entity';
import { Backup, BackupStatus, BackupType } from '../modules/backups/entities/backup.entity';
import { seedUcaseCommission } from './seed-ucase-commission';
import { seedFxRates } from './seed-fx-rates';
import { seedMockProducts } from './seed-mock-products';

// ─── helpers ──────────────────────────────────────────────────────────────────

const DEMO_PRODUCT_IMAGES: Record<string, string> = {
  'Wireless Mouse Pro': '/images/products/10.jpg',
  'Mechanical Keyboard RGB': '/images/products/19.jpg',
  'USB-C Hub 7-in-1': '/images/products/20.jpg',
  'Phone Case Clear': '/images/products/18.jpg',
  'Wireless Earbuds ANC': '/images/products/13.jpg',
  'Cotton T-Shirt': '/images/products/02.jpg',
  'Men Oxford Shirt': '/images/products/22.jpg',
  'Running Shoes Lite': '/images/products/09.jpg',
  'Hydrating Toner 200ml': '/images/products/15.jpg',
  'Matte Lipstick': '/images/products/28.jpg',
  'Desk Lamp LED': '/images/products/11.jpg',
  'Non-stick Pan 28cm': '/images/products/26.jpg',
  'Yoga Mat Pro 6mm': '/images/products/16.jpg',
  'Camping Tent 2-Person': '/images/products/32.jpg',
  'Mystery Novel Vol.1': '/images/products/34.jpg',
  'English Grammar B1': '/images/products/35.jpg',
  'Potato Chips Classic': '/images/products/03.jpg',
  'Sparkling Water 6-pack': '/images/products/36.jpg',
  'Face Serum Vitamin C': '/images/products/27.jpg',
  'Building Blocks 200pcs': '/images/products/29.jpg',
  'Cotton T-Shirt Pending': '/images/products/02.jpg',
  'Gold Enrollment Package': '/images/products/01.jpg',
};

const PLACEHOLDER_IMG = (label: string) =>
  `https://placehold.co/800x800/png?text=${encodeURIComponent(label)}`;

function money(n: number): string { return Number(n).toFixed(2); }

function firstImage(images: string[] | null | undefined): string | null {
  const url = images?.[0]?.trim();
  return url ?? null;
}

function seedReferralCode(email: string): string {
  const local = email.split('@')[0].replace(/[^a-z0-9]/gi, '').toUpperCase();
  return local.length <= 8 ? local.padEnd(8, '0') : local.slice(-8);
}

function resolveAdminPassword(): string {
  return (process.env.SEED_ADMIN_PASSWORD ?? 'Admin123!').replace(/^"|"$/g, '');
}

function resolveDefaultPassword(): string {
  return (process.env.SEED_DEFAULT_PASSWORD ?? 'Seed123456!').replace(/^"|"$/g, '');
}

async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

function encryptFinanceSecret(plain: string): string {
  const hex = process.env.FINANCE_ENCRYPTION_KEY;
  if (!hex) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FINANCE_ENCRYPTION_KEY must be set in production');
    }
  }
  const resolved =
    hex ??
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const key = Buffer.from(resolved, 'hex');
  if (key.length !== 32) throw new Error('FINANCE_ENCRYPTION_KEY must be 32 bytes (64 hex)');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join('.');
}

const days = (n: number, from = new Date()) => new Date(from.getTime() + n * 86_400_000);

function rmaWindowEndsAt(deliveredAt: Date): Date {
  const end = new Date(deliveredAt);
  end.setUTCDate(end.getUTCDate() + RMA_WINDOW_DAYS);
  return end;
}

// ─── upsert helpers ────────────────────────────────────────────────────────────

async function upsertUser(repo: Repository<User>, item: {
  email: string; password: string; fullName: string; roles: UserRole[];
  status?: UserStatus; pendingRoles?: UserRole[] | null; shopId?: string | null;
}): Promise<User> {
  const email = item.email.toLowerCase();
  const existing = await repo.findOne({ where: { email } });
  const ph = await hashPassword(item.password);
  const status = item.status ?? UserStatus.ACTIVE;
  if (existing) {
    existing.passwordHash = ph;
    existing.fullName = item.fullName;
    existing.roles = item.roles;
    existing.status = status;
    existing.pendingRoles = item.pendingRoles ?? null;
    if (item.shopId !== undefined) existing.shopId = item.shopId;
    if (!existing.referralCode) existing.referralCode = seedReferralCode(email);
    return repo.save(existing);
  }
  return repo.save(repo.create({
    email, passwordHash: ph, fullName: item.fullName, avatarUrl: null,
    status, roles: item.roles, pendingRoles: item.pendingRoles ?? null,
    shopId: item.shopId ?? null, referrerId: null,
    referralCode: seedReferralCode(email), walletPinHash: null,
    mlmRank: 1, consecutiveQualifyingMonths: 0, referralRateOverride: null,
  }));
}

const SEED_SHOP_BANK = {
  bankName: 'Vietcombank',
  accountNumber: '0011004012345',
  accountName: 'SEED ELECTRONICS STORE',
  qrUrl: null as string | null,
};

async function upsertShop(repo: Repository<Shop>, data: Partial<Shop> & {
  ownerId: string; name: string; taxId: string; countryCode: string;
  documentUrl: string; status: ShopStatus;
  bankInfo?: Shop['bankInfo'];
}): Promise<Shop> {
  const existing = await repo.findOne({ where: { ownerId: data.ownerId } });
  const fields = {
    name: data.name, taxId: data.taxId, countryCode: data.countryCode,
    documentUrl: data.documentUrl, status: data.status,
    rejectionReason: data.rejectionReason ?? null,
    violationFlag: data.violationFlag ?? false,
    isSuspended: data.isSuspended ?? false,
    logoUrl: data.logoUrl ?? null, bannerUrl: data.bannerUrl ?? null,
    bankInfo: data.bankInfo ?? SEED_SHOP_BANK,
  };
  if (existing) return repo.save(Object.assign(existing, fields));
  return repo.save(repo.create({ ownerId: data.ownerId, ...fields }));
}

type SeedCategory = { slug: string; name: string; nameVi: string; nameTw: string; parentSlug?: string; };

async function upsertCategory(repo: Repository<Category>, item: SeedCategory): Promise<Category> {
  const id = `cat-${item.slug}`;
  const parentId = item.parentSlug ? `cat-${item.parentSlug}` : null;
  const existing = await repo.findOne({ where: { id } });
  if (existing) {
    Object.assign(existing, { slug: item.slug, name: item.name, nameVi: item.nameVi, nameTw: item.nameTw, parentId });
    return repo.save(existing);
  }
  return repo.save(repo.create({ id, slug: item.slug, name: item.name, nameVi: item.nameVi, nameTw: item.nameTw, parentId }));
}

async function upsertProduct(repo: Repository<Product>, data: {
  shopId: string; title: string; description: string; categoryId: string;
  images: string[]; attributes: Record<string, unknown> | null;
  status: ProductStatus; rejectionReason?: string | null;
}): Promise<Product> {
  const existing = await repo.findOne({ where: { shopId: data.shopId, title: data.title } });
  if (existing) return repo.save(Object.assign(existing, { ...data, rejectionReason: data.rejectionReason ?? null }));
  return repo.save(repo.create({ ...data, rejectionReason: data.rejectionReason ?? null }));
}

async function upsertWarehouse(repo: Repository<Warehouse>, data: {
  shopId: string; code: string; address: string | null;
}): Promise<Warehouse> {
  const existing = await repo.findOne({ where: { shopId: data.shopId, code: data.code } });
  if (existing) { existing.address = data.address; return repo.save(existing); }
  return repo.save(repo.create(data));
}

async function upsertVariant(repo: Repository<Variant>, data: {
  shopId: string; productId: string; sku: string; sellingPrice: string;
  options?: Record<string, string> | null; images?: string[]; isEnrollmentPackage?: boolean;
}): Promise<Variant> {
  const existing = await repo.findOne({ where: { shopId: data.shopId, sku: data.sku } });
  if (existing) {
    Object.assign(existing, {
      productId: data.productId, sellingPrice: data.sellingPrice,
      options: data.options ?? null, images: data.images ?? [],
      isEnrollmentPackage: data.isEnrollmentPackage ?? false,
    });
    return repo.save(existing);
  }
  return repo.save(repo.create({
    shopId: data.shopId, productId: data.productId, sku: data.sku,
    sellingPrice: data.sellingPrice, options: data.options ?? null,
    images: data.images ?? [], isEnrollmentPackage: data.isEnrollmentPackage ?? false,
  }));
}

async function setWhInv(repo: Repository<WarehouseInventory>, warehouseId: string, variantId: string, available: number, reserved = 0): Promise<void> {
  const existing = await repo.findOne({ where: { warehouseId, variantId } });
  if (existing) { existing.availableStock = available; existing.reservedStock = reserved; await repo.save(existing); }
  else await repo.save(repo.create({ warehouseId, variantId, availableStock: available, reservedStock: reserved }));
}

async function ensureWallet(repo: Repository<Wallet>, userId: string, balance = '0.00'): Promise<Wallet> {
  let w = await repo.findOne({ where: { userId } });
  if (!w) w = repo.create({ userId, availableBalance: '0.00', frozenBalance: '0.00', currency: WALLET_CURRENCY_PTS });
  w.availableBalance = balance;
  w.currency = WALLET_CURRENCY_PTS;
  return repo.save(w);
}

async function buildClosure(repo: Repository<MlmClosure>, userId: string, referrerId: string | null): Promise<void> {
  await repo.delete({ descendantId: userId });
  await repo.save(repo.create({ ancestorId: userId, descendantId: userId, depth: 0 }));
  if (!referrerId) return;
  const ancestors = await repo.find({ where: { descendantId: referrerId } });
  if (ancestors.length === 0) {
    await repo.save(repo.create({ ancestorId: referrerId, descendantId: userId, depth: 1 }));
    return;
  }
  await repo.save(ancestors.map((a) => repo.create({ ancestorId: a.ancestorId, descendantId: userId, depth: a.depth + 1 })));
}

// ─── categories ───────────────────────────────────────────────────────────────

const CATEGORIES: SeedCategory[] = [
  { slug: 'electronics', name: 'Electronics', nameVi: 'Điện tử', nameTw: '電子產品' },
  { slug: 'phones-accessories', name: 'Phones & Accessories', nameVi: 'Điện thoại & phụ kiện', nameTw: '手機與配件', parentSlug: 'electronics' },
  { slug: 'computers-peripherals', name: 'Computers & Peripherals', nameVi: 'Máy tính & linh kiện', nameTw: '電腦與周邊', parentSlug: 'electronics' },
  { slug: 'audio', name: 'Audio', nameVi: 'Âm thanh', nameTw: '音響設備', parentSlug: 'electronics' },
  { slug: 'fashion', name: 'Fashion', nameVi: 'Thời trang', nameTw: '時尚' },
  { slug: 'men-fashion', name: 'Men', nameVi: 'Nam', nameTw: '男裝', parentSlug: 'fashion' },
  { slug: 'women-fashion', name: 'Women', nameVi: 'Nữ', nameTw: '女裝', parentSlug: 'fashion' },
  { slug: 'footwear', name: 'Footwear', nameVi: 'Giày dép', nameTw: '鞋類', parentSlug: 'fashion' },
  { slug: 'home-living', name: 'Home & Living', nameVi: 'Nhà cửa & đời sống', nameTw: '居家生活' },
  { slug: 'furniture', name: 'Furniture', nameVi: 'Nội thất', nameTw: '傢俱', parentSlug: 'home-living' },
  { slug: 'lighting', name: 'Lighting', nameVi: 'Đèn & chiếu sáng', nameTw: '燈飾照明', parentSlug: 'home-living' },
  { slug: 'kitchen', name: 'Kitchen', nameVi: 'Nhà bếp', nameTw: '廚房用品', parentSlug: 'home-living' },
  { slug: 'beauty', name: 'Beauty', nameVi: 'Làm đẹp', nameTw: '美妝' },
  { slug: 'skincare', name: 'Skincare', nameVi: 'Chăm sóc da', nameTw: '護膚', parentSlug: 'beauty' },
  { slug: 'makeup', name: 'Makeup', nameVi: 'Trang điểm', nameTw: '彩妝', parentSlug: 'beauty' },
  { slug: 'toys', name: 'Toys', nameVi: 'Đồ chơi', nameTw: '玩具' },
  { slug: 'building-toys', name: 'Building Sets', nameVi: 'Lắp ráp', nameTw: '積木組合', parentSlug: 'toys' },
  { slug: 'outdoor-toys', name: 'Outdoor Toys', nameVi: 'Ngoài trời', nameTw: '戶外玩具', parentSlug: 'toys' },
  { slug: 'sports', name: 'Sports & Outdoors', nameVi: 'Thể thao & ngoài trời', nameTw: '運動與戶外' },
  { slug: 'fitness', name: 'Fitness', nameVi: 'Thể hình', nameTw: '健身', parentSlug: 'sports' },
  { slug: 'camping', name: 'Camping', nameVi: 'Cắm trại', nameTw: '露營', parentSlug: 'sports' },
  { slug: 'books', name: 'Books', nameVi: 'Sách', nameTw: '書籍' },
  { slug: 'fiction', name: 'Fiction', nameVi: 'Văn học', nameTw: '小說', parentSlug: 'books' },
  { slug: 'education-books', name: 'Education', nameVi: 'Giáo dục', nameTw: '教育', parentSlug: 'books' },
  { slug: 'groceries', name: 'Groceries', nameVi: 'Thực phẩm', nameTw: '食品雜貨' },
  { slug: 'snacks', name: 'Snacks', nameVi: 'Đồ ăn vặt', nameTw: '零食', parentSlug: 'groceries' },
  { slug: 'beverages', name: 'Beverages', nameVi: 'Đồ uống', nameTw: '飲料', parentSlug: 'groceries' },
];

// ─── main ─────────────────────────────────────────────────────────────────────

async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  const adminEmail = (process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com').toLowerCase();
  const adminPassword = resolveAdminPassword();
  const defaultPassword = resolveDefaultPassword();

  // ── Step 0: schema migrations + full truncate ──────────────────────────────
  const bootstrap = new DataSource({ type: 'postgres', url: databaseUrl, entities: [], synchronize: false });
  await bootstrap.initialize();
  await bootstrap.query(`
    ALTER TABLE products DROP COLUMN IF EXISTS stock;
    ALTER TABLE products DROP COLUMN IF EXISTS sku;
    ALTER TABLE products DROP COLUMN IF EXISTS price;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'inventory_slips') THEN
        ALTER TABLE inventory_slips DROP COLUMN IF EXISTS sku;
        ALTER TABLE inventory_slips DROP COLUMN IF EXISTS quantity;
        ALTER TABLE inventory_slips DROP COLUMN IF EXISTS unit_cost;
      END IF;
    END $$;
    DROP INDEX IF EXISTS uq_products_shop_sku;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_variants' AND column_name = 'price')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'inventory_variants' AND column_name = 'selling_price')
      THEN ALTER TABLE inventory_variants RENAME COLUMN price TO selling_price; END IF;
    END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_items')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'order_items' AND column_name = 'image_snapshot')
      THEN ALTER TABLE order_items ADD COLUMN image_snapshot varchar(2048) NULL; END IF;
    END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'shops')
        AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'shops' AND column_name = 'bank_info')
      THEN ALTER TABLE shops ADD COLUMN bank_info jsonb NULL; END IF;
    END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'orders') THEN
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof_url VARCHAR(2048) NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof_uploaded_at TIMESTAMPTZ NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_first_proof_at TIMESTAMPTZ NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_rejected_reason VARCHAR(500) NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_reject_count INT NOT NULL DEFAULT 0;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_dispute_reason VARCHAR(500) NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof_history JSONB NOT NULL DEFAULT '[]'::jsonb;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_proof_purged_at TIMESTAMPTZ NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_escalated_at TIMESTAMPTZ NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfillment_escalated_at TIMESTAMPTZ NULL;
        ALTER TABLE orders ADD COLUMN IF NOT EXISTS sales_eligible_at TIMESTAMPTZ NULL;
        EXECUTE 'CREATE INDEX IF NOT EXISTS "IDX_orders_sales_eligible_at" ON orders (sales_eligible_at)';
      END IF;
    END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'rma_requests') THEN
        ALTER TABLE rma_requests ADD COLUMN IF NOT EXISTS evidence_purged_count INT NOT NULL DEFAULT 0;
        ALTER TABLE rma_requests ADD COLUMN IF NOT EXISTS refund_proof_purged_at TIMESTAMPTZ NULL;
      END IF;
    END $$;
    CREATE TABLE IF NOT EXISTS commission_period_marks (
      year_month VARCHAR(7) PRIMARY KEY,
      marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      marked_by UUID NOT NULL,
      note VARCHAR(500) NULL
    );
    CREATE TABLE IF NOT EXISTS platform_fee_period_marks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      shop_id UUID NOT NULL,
      year_month VARCHAR(7) NOT NULL,
      marked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      marked_by UUID NOT NULL,
      note VARCHAR(500) NULL,
      UNIQUE (shop_id, year_month)
    );
    CREATE TABLE IF NOT EXISTS order_fulfillment_complaints (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      order_id UUID NOT NULL,
      buyer_id UUID NOT NULL,
      shop_id UUID NOT NULL,
      reason VARCHAR(500) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'wallets') THEN
        ALTER TABLE wallets ALTER COLUMN currency SET DEFAULT 'PTS';
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'payout_requests') THEN
        ALTER TABLE payout_requests ADD COLUMN IF NOT EXISTS fiat_amount NUMERIC(14,2) NULL;
        ALTER TABLE payout_requests ALTER COLUMN currency SET DEFAULT 'PTS';
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'finance_configs') THEN
        ALTER TABLE finance_configs ADD COLUMN IF NOT EXISTS point_usd_value NUMERIC(18,8) NOT NULL DEFAULT 0.99999;
      END IF;
    END $$;
  `);
  // Full truncate — order matters (child tables first)
  await bootstrap.query(`
    DO $$ DECLARE t text; BEGIN
      FOR t IN SELECT unnest(ARRAY[
        'commission_ledger','commission_period_marks','platform_fee_period_marks',
        'monthly_volume_snapshots','mlm_closure',
        'payout_requests','wallet_transactions','wallets',
        'seller_payout_items','seller_payouts','finance_configs',
        'marketing_assets','marketing_folders','promotions','banners',
        'product_review_replies','product_reviews',
        'order_fulfillment_complaints',
        'order_proof_files',
        'rma_requests','seller_settlements','order_status_history','order_items','orders',
        'stock_ledger','inventory_transfer_items','inventory_transfers',
        'inventory_slip_items','inventory_slips',
        'warehouse_inventories','inventory_variants','warehouses',
        'products','shops',
        'dsar_requests','audit_logs','backups','notification_users','notification_targets','notifications'
      ]) LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = t) THEN
          EXECUTE 'TRUNCATE TABLE ' || t || ' RESTART IDENTITY CASCADE';
        END IF;
      END LOOP;
    END $$;
  `);
  await bootstrap.destroy();
  console.log('  [truncate] all transactional tables cleared\n');

  const dataSource = new DataSource({
    type: 'postgres', url: databaseUrl,
    entities: [
      User, Shop, Category, Product, Warehouse, WarehouseInventory, Variant,
      InventorySlip, InventorySlipItem, InventoryTransfer, InventoryTransferItem, StockLedger,
      Order, OrderProofFile, OrderItem, OrderStatusHistory, SellerSettlement, RmaRequest,
      AuditLog, Backup, DsarRequest, Promotion, Banner, MarketingFolder, MarketingAsset,
      FinanceConfig, SellerPayout, SellerPayoutItem, FxRate, PlatformFeePeriodMark,
      Wallet, WalletTransaction, PayoutRequest, MlmClosure, MlmRankConfig,
      CommissionLedger, CommissionPeriodMark, MonthlyVolumeSnapshot,
      ProductReview, ProductReviewReply,
    ],
    synchronize: process.env.TYPEORM_SYNC === 'true',
  });
  await dataSource.initialize();
  await seedFxRates(dataSource);

  const usersRepo        = dataSource.getRepository(User);
  const shopsRepo        = dataSource.getRepository(Shop);
  const categoriesRepo   = dataSource.getRepository(Category);
  const productsRepo     = dataSource.getRepository(Product);
  const warehousesRepo   = dataSource.getRepository(Warehouse);
  const variantsRepo     = dataSource.getRepository(Variant);
  const whInvRepo        = dataSource.getRepository(WarehouseInventory);
  const slipsRepo        = dataSource.getRepository(InventorySlip);
  const slipItemsRepo    = dataSource.getRepository(InventorySlipItem);
  const ledgerRepo       = dataSource.getRepository(StockLedger);
  const transfersRepo    = dataSource.getRepository(InventoryTransfer);
  const transferItemRepo = dataSource.getRepository(InventoryTransferItem);
  const ordersRepo       = dataSource.getRepository(Order);
  const orderItemsRepo   = dataSource.getRepository(OrderItem);
  const historyRepo      = dataSource.getRepository(OrderStatusHistory);
  const settlementsRepo  = dataSource.getRepository(SellerSettlement);
  const rmaRepo          = dataSource.getRepository(RmaRequest);
  const reviewsRepo      = dataSource.getRepository(ProductReview);
  const repliesRepo      = dataSource.getRepository(ProductReviewReply);
  const auditRepo        = dataSource.getRepository(AuditLog);
  const dsarRepo         = dataSource.getRepository(DsarRequest);
  const backupRepo       = dataSource.getRepository(Backup);
  const promotionsRepo   = dataSource.getRepository(Promotion);
  const bannersRepo      = dataSource.getRepository(Banner);
  const foldersRepo      = dataSource.getRepository(MarketingFolder);
  const assetsRepo       = dataSource.getRepository(MarketingAsset);
  const finConfigRepo    = dataSource.getRepository(FinanceConfig);
  const payoutsRepo      = dataSource.getRepository(SellerPayout);
  const payoutItemsRepo  = dataSource.getRepository(SellerPayoutItem);
  const walletsRepo      = dataSource.getRepository(Wallet);
  const txsRepo          = dataSource.getRepository(WalletTransaction);
  const closureRepo      = dataSource.getRepository(MlmClosure);
  const ranksRepo        = dataSource.getRepository(MlmRankConfig);
  const commRepo         = dataSource.getRepository(CommissionLedger);
  const commissionPeriodMarksRepo = dataSource.getRepository(CommissionPeriodMark);
  const platformFeePeriodMarksRepo = dataSource.getRepository(PlatformFeePeriodMark);

  // ── Step 1: Users ─────────────────────────────────────────────────────────
  console.log('=== 1) Users ===');
  const userDefs: Parameters<typeof upsertUser>[1][] = [
    // buyers
    { email: 'buyer@example.com',           password: defaultPassword, fullName: 'Seed Buyer',           roles: [UserRole.BUYER] },
    { email: 'buyer-pending@example.com',   password: defaultPassword, fullName: 'Buyer Pending Shop',   roles: [UserRole.BUYER] },
    { email: 'buyer-rejected@example.com',  password: defaultPassword, fullName: 'Buyer Rejected Shop',  roles: [UserRole.BUYER] },
    // sellers
    { email: 'seller@example.com',          password: defaultPassword, fullName: 'Seed Seller',          roles: [UserRole.BUYER, UserRole.SELLER] },
    { email: 'seller-suspended@example.com',password: defaultPassword, fullName: 'Suspended Seller',     roles: [UserRole.BUYER, UserRole.SELLER] },
    // staff
    { email: 'warehouse@example.com',       password: defaultPassword, fullName: 'Seed Warehouse Staff', roles: [UserRole.WAREHOUSE] },
    { email: 'cs@example.com',              password: defaultPassword, fullName: 'Seed CS Staff',        roles: [UserRole.CS] },
    { email: 'accountant@example.com',      password: defaultPassword, fullName: 'Seed Accountant',      roles: [UserRole.ACCOUNTANT] },
    // admin
    { email: adminEmail,                    password: adminPassword,   fullName: 'Seed Admin',           roles: [UserRole.ADMIN] },
    { email: 'superadmin@example.com',      password: defaultPassword, fullName: 'Seed Super Admin',     roles: [UserRole.SUPER_ADMIN] },
    // edge-case accounts
    { email: 'locked@example.com',          password: defaultPassword, fullName: 'Locked Buyer',         roles: [UserRole.BUYER], status: UserStatus.LOCKED },
    { email: 'pending.admin@example.com',   password: defaultPassword, fullName: 'Pending Platform Admin', roles: [], pendingRoles: [UserRole.ADMIN], status: UserStatus.PENDING },
    // MLM demo tree
    { email: 'mlm-root@example.com',        password: defaultPassword, fullName: 'MLM Root (Rank 5)',    roles: [UserRole.BUYER] },
    { email: 'mlm-f1a@example.com',         password: defaultPassword, fullName: 'MLM F1-A (Rank 3)',    roles: [UserRole.BUYER] },
    { email: 'mlm-f1b@example.com',         password: defaultPassword, fullName: 'MLM F1-B (Rank 1)',    roles: [UserRole.BUYER] },
    { email: 'mlm-f2@example.com',          password: defaultPassword, fullName: 'MLM F2 under F1-A',    roles: [UserRole.BUYER] },
    // reviewers
    { email: 'reviewer-a@example.com',      password: defaultPassword, fullName: 'Reviewer Anna',        roles: [UserRole.BUYER] },
    { email: 'reviewer-b@example.com',      password: defaultPassword, fullName: 'Reviewer Ben',         roles: [UserRole.BUYER] },
    { email: 'reviewer-c@example.com',      password: defaultPassword, fullName: 'Reviewer Chi',         roles: [UserRole.BUYER] },
    { email: 'reviewer-d@example.com',      password: defaultPassword, fullName: 'Reviewer Dana',        roles: [UserRole.BUYER] },
    { email: 'reviewer-e@example.com',      password: defaultPassword, fullName: 'Reviewer Evan',        roles: [UserRole.BUYER] },
  ];

  const usersByEmail = new Map<string, User>();
  for (const def of userDefs) {
    const u = await upsertUser(usersRepo, def);
    usersByEmail.set(u.email, u);
    console.log(`  ${u.email.padEnd(36)} roles=${u.roles.join(',') || '[]'} status=${u.status}`);
  }

  const seller          = usersByEmail.get('seller@example.com')!;
  const buyer           = usersByEmail.get('buyer@example.com')!;
  const buyerPending    = usersByEmail.get('buyer-pending@example.com')!;
  const buyerRejected   = usersByEmail.get('buyer-rejected@example.com')!;
  const sellerSuspended = usersByEmail.get('seller-suspended@example.com')!;
  const admin           = usersByEmail.get(adminEmail)!;
  const superAdmin      = usersByEmail.get('superadmin@example.com')!;
  const accountant      = usersByEmail.get('accountant@example.com')!;
  const warehouseStaff  = usersByEmail.get('warehouse@example.com')!;
  const csStaff         = usersByEmail.get('cs@example.com')!;
  const mlmRoot         = usersByEmail.get('mlm-root@example.com')!;
  const mlmF1a          = usersByEmail.get('mlm-f1a@example.com')!;
  const mlmF1b          = usersByEmail.get('mlm-f1b@example.com')!;
  const mlmF2           = usersByEmail.get('mlm-f2@example.com')!;

  // ── Step 2: Categories ────────────────────────────────────────────────────
  console.log('\n=== 2) Categories ===');
  for (const c of CATEGORIES) {
    const cat = await upsertCategory(categoriesRepo, c);
    console.log(`  ${c.parentSlug ? '  └ ' : ''}${cat.id.padEnd(30)} ${cat.name}`);
  }

  // ── Step 3: Shops ─────────────────────────────────────────────────────────
  console.log('\n=== 3) Shops ===');
  const approvedShop = await upsertShop(shopsRepo, {
    ownerId: seller.id, name: 'Seed Electronics Store', taxId: '0101234567',
    countryCode: 'VN', documentUrl: PLACEHOLDER_IMG('shop-doc'),
    logoUrl: PLACEHOLDER_IMG('logo'), status: ShopStatus.APPROVED,
    bankInfo: {
      bankName: 'Vietcombank',
      accountNumber: '0011004012345',
      accountName: 'SEED ELECTRONICS STORE',
      qrUrl: PLACEHOLDER_IMG('shop-qr'),
    },
  });
  await upsertShop(shopsRepo, {
    ownerId: buyerPending.id, name: 'Pending Fashion Shop', taxId: '0101234568',
    countryCode: 'VN', documentUrl: PLACEHOLDER_IMG('pending-doc'), status: ShopStatus.PENDING,
    bankInfo: {
      bankName: 'Techcombank',
      accountNumber: '19036581234567',
      accountName: 'PENDING FASHION SHOP',
      qrUrl: null,
    },
  });
  await upsertShop(shopsRepo, {
    ownerId: buyerRejected.id, name: 'Rejected Beauty Shop', taxId: '0101234569',
    countryCode: 'VN', documentUrl: PLACEHOLDER_IMG('rejected-doc'), status: ShopStatus.REJECTED,
    rejectionReason: 'Document unclear — please resubmit',
    bankInfo: {
      bankName: 'MB Bank',
      accountNumber: '0123456789012',
      accountName: 'REJECTED BEAUTY SHOP',
      qrUrl: null,
    },
  });
  await upsertShop(shopsRepo, {
    ownerId: sellerSuspended.id, name: 'Suspended Toys Shop', taxId: '0101234570',
    countryCode: 'VN', documentUrl: PLACEHOLDER_IMG('suspended-doc'),
    status: ShopStatus.REJECTED, rejectionReason: 'Policy violation',
    violationFlag: true, isSuspended: true,
    bankInfo: {
      bankName: 'BIDV',
      accountNumber: '21110000123456',
      accountName: 'SUSPENDED TOYS SHOP',
      qrUrl: null,
    },
  });
  // Bind staff to approved shop
  warehouseStaff.shopId = approvedShop.id; await usersRepo.save(warehouseStaff);
  csStaff.shopId = approvedShop.id;        await usersRepo.save(csStaff);
  console.log(`  APPROVED   ${approvedShop.name} (${approvedShop.id})`);
  console.log(`  PENDING    Pending Fashion Shop`);
  console.log(`  REJECTED   Rejected Beauty Shop`);
  console.log(`  SUSPENDED  Suspended Toys Shop`);
  console.log(`  staff: warehouse@/cs@ → shopId=${approvedShop.id}`);

  // ── Step 4: Products + Variants ───────────────────────────────────────────
  console.log('\n=== 4) Products + Variants ===');
  type PV = { sku: string; sellingPrice: string; options?: Record<string,string>; images?: string[]; isEnrollmentPackage?: boolean; };
  type SP = { title: string; desc: string; cat: string; status: ProductStatus; attrs: Record<string,unknown>|null; rejectionReason?: string; variants: PV[]; };

  const seedProducts: SP[] = [
    // Electronics — active with stock
    { title: 'Wireless Mouse Pro',       desc: 'Ergonomic 2.4GHz mouse',           cat: 'cat-computers-peripherals', status: ProductStatus.ACTIVE,   attrs: { brand: 'MQ', dpi: 1600 },
      variants: [{ sku: 'SEED-MOUSE-001', sellingPrice: '299.00', options: { color: 'black' } }] },
    { title: 'Mechanical Keyboard RGB',  desc: 'TKL layout, Cherry MX Blue',        cat: 'cat-computers-peripherals', status: ProductStatus.ACTIVE,   attrs: { switches: 'blue', layout: 'TKL' },
      variants: [{ sku: 'SEED-KB-001', sellingPrice: '890.00', options: { layout: 'ANSI' } }] },
    { title: 'USB-C Hub 7-in-1',         desc: 'HDMI, USB3, SD card, PD100W',       cat: 'cat-computers-peripherals', status: ProductStatus.ACTIVE,   attrs: { ports: 7 },
      variants: [{ sku: 'SEED-HUB-001', sellingPrice: '499.00' }] },
    { title: 'Phone Case Clear',         desc: 'Universal TPU clear case',          cat: 'cat-phones-accessories',    status: ProductStatus.ACTIVE,   attrs: { material: 'TPU' },
      variants: [{ sku: 'SEED-CASE-001', sellingPrice: '120.00', options: { model: 'universal' } }] },
    { title: 'Wireless Earbuds ANC',     desc: 'Active noise cancelling, 28h',      cat: 'cat-audio',                 status: ProductStatus.ACTIVE,   attrs: { anc: true, batteryHours: 28 },
      variants: [{ sku: 'SEED-EAR-001', sellingPrice: '590.00' }] },
    // Fashion — multi-variant
    { title: 'Cotton T-Shirt',           desc: 'Unisex everyday tee',               cat: 'cat-women-fashion',         status: ProductStatus.ACTIVE,   attrs: { material: 'cotton' },
      variants: [
        { sku: 'SEED-TEE-M-BLK', sellingPrice: '155.00', options: { size: 'M', color: 'black' }, images: [PLACEHOLDER_IMG('tee-black')] },
        { sku: 'SEED-TEE-L-RED', sellingPrice: '165.00', options: { size: 'L', color: 'red'   }, images: [PLACEHOLDER_IMG('tee-red')] },
        { sku: 'SEED-TEE-XL-WHT',sellingPrice: '165.00', options: { size: 'XL', color: 'white'}, images: [PLACEHOLDER_IMG('tee-white')] },
      ] },
    { title: 'Men Oxford Shirt',         desc: 'Classic cotton oxford',             cat: 'cat-men-fashion',           status: ProductStatus.ACTIVE,   attrs: { material: 'cotton' },
      variants: [
        { sku: 'SEED-OXFORD-M', sellingPrice: '340.00', options: { size: 'M', color: 'blue' } },
        { sku: 'SEED-OXFORD-L', sellingPrice: '340.00', options: { size: 'L', color: 'blue' } },
      ] },
    { title: 'Running Shoes Lite',       desc: 'Breathable mesh, lightweight',      cat: 'cat-footwear',              status: ProductStatus.ACTIVE,   attrs: { sport: 'running' },
      variants: [
        { sku: 'SEED-SHOE-41', sellingPrice: '720.00', options: { size: '41' } },
        { sku: 'SEED-SHOE-42', sellingPrice: '720.00', options: { size: '42' } },
        { sku: 'SEED-SHOE-43', sellingPrice: '720.00', options: { size: '43' } },
      ] },
    // Beauty
    { title: 'Hydrating Toner 200ml',    desc: 'Alcohol-free, daily use',           cat: 'cat-skincare',              status: ProductStatus.ACTIVE,   attrs: { volumeMl: 200 },
      variants: [{ sku: 'SEED-TONER-001', sellingPrice: '185.00' }] },
    { title: 'Matte Lipstick',           desc: 'Long-wear, 24h formula',            cat: 'cat-makeup',                status: ProductStatus.ACTIVE,   attrs: { finish: 'matte' },
      variants: [
        { sku: 'SEED-LIP-RED',  sellingPrice: '140.00', options: { shade: 'ruby'  } },
        { sku: 'SEED-LIP-PINK', sellingPrice: '140.00', options: { shade: 'blush' } },
      ] },
    // Home
    { title: 'Desk Lamp LED',            desc: 'Adjustable colour temp, USB-C',     cat: 'cat-lighting',              status: ProductStatus.ACTIVE,   attrs: { colorTemp: '3000-6000K' },
      variants: [{ sku: 'SEED-LAMP-001', sellingPrice: '450.00' }] },
    { title: 'Non-stick Pan 28cm',       desc: 'PFOA-free coating, induction safe', cat: 'cat-kitchen',               status: ProductStatus.ACTIVE,   attrs: { diameterCm: 28 },
      variants: [{ sku: 'SEED-PAN-001',  sellingPrice: '320.00' }] },
    // Sports
    { title: 'Yoga Mat Pro 6mm',         desc: 'Anti-slip TPE, eco-friendly',       cat: 'cat-fitness',               status: ProductStatus.ACTIVE,   attrs: { thicknessMm: 6 },
      variants: [
        { sku: 'SEED-YOGA-PUR', sellingPrice: '280.00', options: { color: 'purple' } },
        { sku: 'SEED-YOGA-BLK', sellingPrice: '280.00', options: { color: 'black'  } },
      ] },
    { title: 'Camping Tent 2-Person',    desc: 'Waterproof 3000mm, quick-pitch',    cat: 'cat-camping',               status: ProductStatus.ACTIVE,   attrs: { persons: 2, waterproofMm: 3000 },
      variants: [{ sku: 'SEED-TENT-001', sellingPrice: '1200.00' }] },
    // Books
    { title: 'Mystery Novel Vol.1',      desc: 'Bestselling detective thriller',    cat: 'cat-fiction',               status: ProductStatus.ACTIVE,   attrs: { pages: 320, language: 'en' },
      variants: [{ sku: 'SEED-BOOK-FIC', sellingPrice: '119.00' }] },
    { title: 'English Grammar B1',       desc: 'Cambridge-aligned workbook',        cat: 'cat-education-books',       status: ProductStatus.ACTIVE,   attrs: { level: 'B1' },
      variants: [{ sku: 'SEED-BOOK-EDU', sellingPrice: '165.00' }] },
    // Groceries
    { title: 'Potato Chips Classic',     desc: 'Lightly salted, 150g',              cat: 'cat-snacks',                status: ProductStatus.ACTIVE,   attrs: { weightG: 150 },
      variants: [{ sku: 'SEED-CHIPS-001', sellingPrice: '25.00' }] },
    { title: 'Sparkling Water 6-pack',   desc: 'Natural mineral, zero sugar',       cat: 'cat-beverages',             status: ProductStatus.ACTIVE,   attrs: { bottles: 6 },
      variants: [{ sku: 'SEED-WATER-001', sellingPrice: '69.00' }] },
    // Edge cases
    { title: 'Face Serum Vitamin C',     desc: 'Brightening 30ml',                  cat: 'cat-skincare',              status: ProductStatus.REJECTED, attrs: null,
      rejectionReason: 'Incomplete product description — resubmit',
      variants: [{ sku: 'SEED-SERUM-001', sellingPrice: '240.00' }] },
    { title: 'Building Blocks 200pcs',   desc: 'Hidden by seller',                  cat: 'cat-building-toys',         status: ProductStatus.HIDDEN,   attrs: { pieces: 200 },
      variants: [{ sku: 'SEED-BLOCKS-001', sellingPrice: '399.00' }] },
    { title: 'Cotton T-Shirt Pending',   desc: 'Awaiting review',                   cat: 'cat-women-fashion',         status: ProductStatus.PENDING,  attrs: { material: 'cotton' },
      variants: [{ sku: 'SEED-TEE-PEND', sellingPrice: '155.00' }] },
    // MLM enrollment SKU
    { title: 'Gold Enrollment Package',  desc: 'MLM membership enrollment SKU',     cat: 'cat-computers-peripherals', status: ProductStatus.ACTIVE,   attrs: { mlm: true },
      variants: [{ sku: 'PKG-GOLD', sellingPrice: '2000.00', isEnrollmentPackage: true }] },
  ];

  const skuToVariant = new Map<string, Variant>();
  const skuToProduct = new Map<string, Product>();
  for (const sp of seedProducts) {
    const prod = await upsertProduct(productsRepo, {
      shopId: approvedShop.id, title: sp.title, description: sp.desc,
      categoryId: sp.cat, images: [DEMO_PRODUCT_IMAGES[sp.title] || PLACEHOLDER_IMG(sp.title.toLowerCase().replace(/\s+/g, '-').slice(0, 20))],
      attributes: sp.attrs, status: sp.status, rejectionReason: sp.rejectionReason,
    });
    for (const v of sp.variants) {
      const variant = await upsertVariant(variantsRepo, {
        shopId: approvedShop.id, productId: prod.id, sku: v.sku,
        sellingPrice: v.sellingPrice, options: v.options ?? null,
        images: v.images ?? [], isEnrollmentPackage: v.isEnrollmentPackage ?? false,
      });
      skuToVariant.set(v.sku, variant);
      skuToProduct.set(v.sku, prod);
    }
    console.log(`  ${sp.status.padEnd(8)} ${sp.title} → ${sp.variants.map(v=>v.sku).join(', ')}`);
  }

  // ── Step 5: Warehouses ────────────────────────────────────────────────────
  console.log('\n=== 5) Warehouses ===');
  const whHn  = await upsertWarehouse(warehousesRepo, { shopId: approvedShop.id, code: 'KHO-HN',  address: '12 Nguyễn Trãi, Thanh Xuân, Hà Nội' });
  const whHcm = await upsertWarehouse(warehousesRepo, { shopId: approvedShop.id, code: 'KHO-HCM', address: '45 Lê Lợi, Q.1, TP.HCM' });
  console.log(`  ${whHn.code}  ${whHn.address}`);
  console.log(`  ${whHcm.code} ${whHcm.address}`);

  // ── Step 6: Inventory slips + ledger ─────────────────────────────────────
  console.log('\n=== 6) Inventory slips + ledger ===');

  // Helper: create slip + items + optional ledger entries
  async function createSlip(opts: {
    code: string; type: InventorySlipType; status: InventorySlipStatus;
    warehouseCode: string; note: string; createdById: string;
    lines: { sku: string; qty: number; unitCost?: string | null; qBefore?: number; qAfter?: number; }[];
  }): Promise<void> {
    const wh = opts.warehouseCode === 'KHO-HN' ? whHn : whHcm;
    const slipEntity = slipsRepo.create({
      shopId: approvedShop.id, code: opts.code, type: opts.type, status: opts.status,
      warehouseCode: opts.warehouseCode, locationNote: opts.note,
      createdByUserId: opts.createdById,
      processedAt: opts.status !== InventorySlipStatus.PENDING ? new Date() : null,
    } as any);
    const slip: InventorySlip = await slipsRepo.save(slipEntity) as unknown as InventorySlip;
    for (const line of opts.lines) {
      const item = await slipItemsRepo.save(slipItemsRepo.create({
        slipId: slip.id, sku: line.sku, quantity: line.qty, unitCost: line.unitCost ?? null,
      }));
      if (opts.status === InventorySlipStatus.APPROVED && line.qBefore != null && line.qAfter != null) {
        await ledgerRepo.save(ledgerRepo.create({
          slipId: slip.id, slipItemId: item.id, shopId: approvedShop.id,
          warehouseId: wh.id, sku: line.sku, type: opts.type,
          quantity: line.qty, quantityBefore: line.qBefore, quantityAfter: line.qAfter,
        }));
      }
    }
    console.log(`  ${opts.status.padEnd(8)} ${opts.type.padEnd(11)} ${opts.code}  (${opts.lines.length} lines)`);
  }

  // APPROVED IN slips — establish initial stock (these match warehouse_inventories below)
  await createSlip({ code: 'PN-SEED-001', type: InventorySlipType.IN, status: InventorySlipStatus.APPROVED,
    warehouseCode: 'KHO-HN', note: '[SEED] initial stock IN HN', createdById: seller.id,
    lines: [
      { sku: 'SEED-MOUSE-001', qty: 100, unitCost: null, qBefore: 0, qAfter: 100 },
      { sku: 'SEED-KB-001',    qty: 50,  unitCost: null, qBefore: 0, qAfter: 50  },
      { sku: 'SEED-HUB-001',   qty: 40,  unitCost: null, qBefore: 0, qAfter: 40  },
      { sku: 'SEED-TEE-M-BLK', qty: 60,  unitCost: null, qBefore: 0, qAfter: 60  },
      { sku: 'SEED-TEE-L-RED', qty: 40,  unitCost: null, qBefore: 0, qAfter: 40  },
      { sku: 'SEED-TEE-XL-WHT',qty: 30,  unitCost: null, qBefore: 0, qAfter: 30  },
      { sku: 'SEED-OXFORD-M',  qty: 25,  unitCost: null, qBefore: 0, qAfter: 25  },
      { sku: 'SEED-OXFORD-L',  qty: 25,  unitCost: null, qBefore: 0, qAfter: 25  },
      { sku: 'SEED-SHOE-41',   qty: 15,  unitCost: null, qBefore: 0, qAfter: 15  },
      { sku: 'SEED-SHOE-42',   qty: 20,  unitCost: null, qBefore: 0, qAfter: 20  },
      { sku: 'SEED-SHOE-43',   qty: 15,  unitCost: null, qBefore: 0, qAfter: 15  },
      { sku: 'SEED-TONER-001', qty: 30,  unitCost: null, qBefore: 0, qAfter: 30  },
      { sku: 'SEED-LIP-RED',   qty: 20,  unitCost: null, qBefore: 0, qAfter: 20  },
      { sku: 'SEED-LIP-PINK',  qty: 20,  unitCost: null, qBefore: 0, qAfter: 20  },
      { sku: 'SEED-LAMP-001',  qty: 20,  unitCost: null, qBefore: 0, qAfter: 20  },
      { sku: 'SEED-PAN-001',   qty: 15,  unitCost: null, qBefore: 0, qAfter: 15  },
      { sku: 'SEED-YOGA-PUR',  qty: 25,  unitCost: null, qBefore: 0, qAfter: 25  },
      { sku: 'SEED-YOGA-BLK',  qty: 25,  unitCost: null, qBefore: 0, qAfter: 25  },
      { sku: 'SEED-TENT-001',  qty: 10,  unitCost: null, qBefore: 0, qAfter: 10  },
      { sku: 'SEED-BOOK-FIC',  qty: 50,  unitCost: null, qBefore: 0, qAfter: 50  },
      { sku: 'SEED-BOOK-EDU',  qty: 50,  unitCost: null, qBefore: 0, qAfter: 50  },
      { sku: 'PKG-GOLD',       qty: 20,  unitCost: null, qBefore: 0, qAfter: 20  },
    ],
  });
  await createSlip({ code: 'PN-SEED-002', type: InventorySlipType.IN, status: InventorySlipStatus.APPROVED,
    warehouseCode: 'KHO-HCM', note: '[SEED] initial stock IN HCM', createdById: seller.id,
    lines: [
      { sku: 'SEED-MOUSE-001', qty: 80,  unitCost: null, qBefore: 0, qAfter: 80  },
      { sku: 'SEED-KB-001',    qty: 30,  unitCost: null, qBefore: 0, qAfter: 30  },
      { sku: 'SEED-EAR-001',   qty: 40,  unitCost: null, qBefore: 0, qAfter: 40  },
      { sku: 'SEED-CASE-001',  qty: 80,  unitCost: null, qBefore: 0, qAfter: 80  },
      { sku: 'SEED-CHIPS-001', qty: 100, unitCost: null, qBefore: 0, qAfter: 100 },
      { sku: 'SEED-WATER-001', qty: 60,  unitCost: null, qBefore: 0, qAfter: 60  },
    ],
  });
  // PENDING slips — for approve/reject demo
  await createSlip({ code: 'PN-SEED-003', type: InventorySlipType.IN, status: InventorySlipStatus.PENDING,
    warehouseCode: 'KHO-HN', note: '[SEED] pending IN — approve to restock mouse+kb', createdById: seller.id,
    lines: [{ sku: 'SEED-MOUSE-001', qty: 30 }, { sku: 'SEED-KB-001', qty: 20 }],
  });
  await createSlip({ code: 'PN-SEED-004', type: InventorySlipType.ADJUST_IN, status: InventorySlipStatus.PENDING,
    warehouseCode: 'KHO-HCM', note: '[SEED] pending ADJUST_IN earbuds', createdById: seller.id,
    lines: [{ sku: 'SEED-EAR-001', qty: 10 }],
  });
  await createSlip({ code: 'PN-SEED-005', type: InventorySlipType.ADJUST_OUT, status: InventorySlipStatus.PENDING,
    warehouseCode: 'KHO-HCM', note: '[SEED] pending ADJUST_OUT overstock qty=500 → expect 422 INSUFFICIENT_STOCK', createdById: seller.id,
    lines: [{ sku: 'SEED-KB-001', qty: 500 }],
  });
  // REJECTED slip
  await createSlip({ code: 'PN-SEED-006', type: InventorySlipType.ADJUST_OUT, status: InventorySlipStatus.REJECTED,
    warehouseCode: 'KHO-HN', note: '[SEED] rejected write-off', createdById: seller.id,
    lines: [{ sku: 'SEED-MOUSE-001', qty: 15 }],
  });

  // ── Step 6a: Warehouse Inventories (consistent with approved slips) ────────
  console.log('\n=== 6a) Warehouse inventories ===');
  const whInvDef: { wh: Warehouse; sku: string; avail: number; res: number }[] = [
    { wh: whHn,  sku: 'SEED-MOUSE-001', avail: 58,  res: 2  },
    { wh: whHn,  sku: 'SEED-KB-001',    avail: 48,  res: 2  },
    { wh: whHn,  sku: 'SEED-HUB-001',   avail: 40,  res: 0  },
    { wh: whHn,  sku: 'SEED-TEE-M-BLK', avail: 56,  res: 4  },
    { wh: whHn,  sku: 'SEED-TEE-L-RED', avail: 39,  res: 1  },
    { wh: whHn,  sku: 'SEED-TEE-XL-WHT',avail: 30,  res: 0  },
    { wh: whHn,  sku: 'SEED-OXFORD-M',  avail: 25,  res: 0  },
    { wh: whHn,  sku: 'SEED-OXFORD-L',  avail: 25,  res: 0  },
    { wh: whHn,  sku: 'SEED-SHOE-41',   avail: 15,  res: 0  },
    { wh: whHn,  sku: 'SEED-SHOE-42',   avail: 20,  res: 0  },
    { wh: whHn,  sku: 'SEED-SHOE-43',   avail: 15,  res: 0  },
    { wh: whHn,  sku: 'SEED-TONER-001', avail: 30,  res: 0  },
    { wh: whHn,  sku: 'SEED-LIP-RED',   avail: 20,  res: 0  },
    { wh: whHn,  sku: 'SEED-LIP-PINK',  avail: 20,  res: 0  },
    { wh: whHn,  sku: 'SEED-LAMP-001',  avail: 20,  res: 0  },
    { wh: whHn,  sku: 'SEED-PAN-001',   avail: 15,  res: 0  },
    { wh: whHn,  sku: 'SEED-YOGA-PUR',  avail: 25,  res: 0  },
    { wh: whHn,  sku: 'SEED-YOGA-BLK',  avail: 25,  res: 0  },
    { wh: whHn,  sku: 'SEED-TENT-001',  avail: 10,  res: 0  },
    { wh: whHn,  sku: 'SEED-BOOK-FIC',  avail: 50,  res: 0  },
    { wh: whHn,  sku: 'SEED-BOOK-EDU',  avail: 50,  res: 0  },
    { wh: whHn,  sku: 'PKG-GOLD',       avail: 20,  res: 0  },
    { wh: whHcm, sku: 'SEED-MOUSE-001', avail: 78,  res: 2  },
    { wh: whHcm, sku: 'SEED-KB-001',    avail: 28,  res: 2  },
    { wh: whHcm, sku: 'SEED-EAR-001',   avail: 40,  res: 0  },
    { wh: whHcm, sku: 'SEED-CASE-001',  avail: 78,  res: 2  },
    { wh: whHcm, sku: 'SEED-CHIPS-001', avail: 99,  res: 1  },
    { wh: whHcm, sku: 'SEED-WATER-001', avail: 59,  res: 1  },
  ];
  for (const d of whInvDef) {
    const v = skuToVariant.get(d.sku);
    if (!v) { console.log(`  skip ${d.sku} (variant missing)`); continue; }
    await setWhInv(whInvRepo, d.wh.id, v.id, d.avail, d.res);
  }
  console.log(`  seeded ${whInvDef.length} warehouse_inventory rows`);

  // ── Step 6b: Inventory Transfers ─────────────────────────────────────────
  console.log('\n=== 6b) Inventory transfers ===');

  async function createTransfer(opts: {
    code: string; from: Warehouse; to: Warehouse; status: InventoryTransferStatus;
    note: string; sku: string; qty: number; receivedQty?: number;
    processedAgo?: number; receivedAgo?: number;
  }): Promise<void> {
    const tf = await transfersRepo.save(transfersRepo.create({
      code: opts.code, fromWarehouseId: opts.from.id, toWarehouseId: opts.to.id,
      status: opts.status, createdByUserId: seller.id,
      approvedByUserId: opts.status !== InventoryTransferStatus.PENDING ? seller.id : null,
      receivedByUserId: opts.status === InventoryTransferStatus.RECEIVED ? seller.id : null,
      shippingNote: opts.note,
      processedAt: opts.processedAgo != null ? days(-opts.processedAgo) : null,
      receivedAt: opts.receivedAgo != null ? days(-opts.receivedAgo) : null,
    }));
    await transferItemRepo.save(transferItemRepo.create({
      transferId: tf.id, sku: opts.sku, quantity: opts.qty, receivedQuantity: opts.receivedQty ?? 0,
    }));
    console.log(`  ${opts.status.padEnd(12)} ${opts.code} ${opts.from.code}→${opts.to.code} ${opts.sku}×${opts.qty}`);
  }

  await createTransfer({ code: 'TF-SEED-001', from: whHcm, to: whHn, status: InventoryTransferStatus.RECEIVED,
    note: '[SEED] completed HCM→HN mouse', sku: 'SEED-MOUSE-001', qty: 10, receivedQty: 10, processedAgo: 5, receivedAgo: 3 });
  await createTransfer({ code: 'TF-SEED-002', from: whHn,  to: whHcm, status: InventoryTransferStatus.IN_TRANSIT,
    note: '[SEED] in-transit HN→HCM keyboard', sku: 'SEED-KB-001', qty: 5, processedAgo: 1 });
  await createTransfer({ code: 'TF-SEED-003', from: whHcm, to: whHn,  status: InventoryTransferStatus.PENDING,
    note: '[SEED] pending HCM→HN earbuds', sku: 'SEED-EAR-001', qty: 8 });
  await createTransfer({ code: 'TF-SEED-004', from: whHcm, to: whHn,  status: InventoryTransferStatus.CANCELLED,
    note: '[SEED] cancelled transfer', sku: 'SEED-HUB-001', qty: 3, processedAgo: 2 });

  // ── Step 7: Orders ────────────────────────────────────────────────────────
  console.log('\n=== 7) Orders ===');

  const seedAddr = { fullName: 'Seed Buyer', phone: '0901234567', line1: '123 Nguyen Hue', city: 'HCM', district: 'Q1', country: 'VN' };
  const mouseVariant = skuToVariant.get('SEED-MOUSE-001')!;
  const kbVariant    = skuToVariant.get('SEED-KB-001')!;
  const earVariant   = skuToVariant.get('SEED-EAR-001')!;
  const pkgVariant   = skuToVariant.get('PKG-GOLD')!;

  async function createOrder(opts: {
    code: string; buyerId: string; status: OrderStatus; pm: PaymentMethod;
    note: string; shippingFee?: string;
    items: { variant: Variant; qty: number }[];
    addHistory?: boolean; withRma?: boolean; withSettlement?: boolean;
    paidAgo?: number; deliveredAgo?: number;
    /** Buyer bill uploaded (OFF_PLATFORM). */
    withProof?: boolean;
    proofUploadedAgoHours?: number;
    escalated?: boolean;
    rejectedReason?: string | null;
    /** Default PENDING_RECONCILE when sales-eligible. */
    settlementStatus?: SettlementStatus;
  }): Promise<Order> {
    const sf = opts.shippingFee ?? '50.00';
    let subtotal = 0;
    for (const i of opts.items) subtotal += Number(i.variant.sellingPrice) * i.qty;
    const total = subtotal + Number(sf);

    const proofAgoH = opts.proofUploadedAgoHours ?? 2;
    const proofAt =
      opts.withProof || opts.escalated || opts.rejectedReason
        ? new Date(Date.now() - proofAgoH * 3600_000)
        : null;

    const paidAt = opts.paidAgo != null ? days(-opts.paidAgo) : null;
    const deliveredAt = opts.deliveredAgo != null ? days(-opts.deliveredAgo) : null;
    const pastRmaWindow =
      deliveredAt != null && new Date() >= rmaWindowEndsAt(deliveredAt);
    const salesEligible =
      opts.status === OrderStatus.DELIVERED &&
      paidAt != null &&
      pastRmaWindow &&
      !opts.withRma;
    const salesEligibleAt = salesEligible && deliveredAt
      ? rmaWindowEndsAt(deliveredAt)
      : null;
    const createSettlement =
      opts.withSettlement === true
        ? true
        : opts.withSettlement === false
          ? false
          : salesEligible;
    if (createSettlement && !salesEligible && opts.status !== OrderStatus.REFUNDED) {
      throw new Error(
        `${opts.code}: seller_settlement requires sales-eligible (paid + delivered + ${RMA_WINDOW_DAYS}d, no active RMA)`,
      );
    }

    const order = await ordersRepo.save(ordersRepo.create({
      regionCode: 'TW', code: opts.code, buyerId: opts.buyerId, shopId: approvedShop.id,
      status: opts.status, subtotal: money(subtotal), shippingFee: sf, total: money(total),
      currency: 'TWD', paymentMethod: opts.pm, shippingAddress: seedAddr, note: opts.note,
      cancelReason: null,
      paidAt,
      deliveredAt,
      salesEligibleAt,
      paymentProofUrl: proofAt ? PLACEHOLDER_IMG(`proof-${opts.code}`) : null,
      paymentProofUploadedAt: proofAt,
      paymentFirstProofAt: proofAt,
      paymentRejectedReason: opts.rejectedReason ?? null,
      paymentRejectCount: opts.rejectedReason ? 1 : 0,
      paymentDisputeReason: null,
      paymentProofHistory: [],
      paymentEscalatedAt: opts.escalated ? new Date(Date.now() - 1 * 3600_000) : null,
    }));

    for (const i of opts.items) {
      const lt = money(Number(i.variant.sellingPrice) * i.qty);
      const prod = skuToProduct.get(i.variant.sku);
      await orderItemsRepo.save(orderItemsRepo.create({
        orderId: order.id, variantId: i.variant.id, warehouseId: whHn.id,
        productId: i.variant.productId, sku: i.variant.sku,
        titleSnapshot: prod?.title ?? i.variant.sku,
        imageSnapshot: firstImage(i.variant.images) ?? firstImage(prod?.images) ?? PLACEHOLDER_IMG(i.variant.sku),
        unitPrice: i.variant.sellingPrice, quantity: i.qty, lineTotal: lt,
      }));
    }

    if (opts.addHistory !== false) {
      const steps: { from: OrderStatus | null; to: OrderStatus }[] = [{ from: null, to: OrderStatus.PENDING }];
      if ([OrderStatus.PAID, OrderStatus.CONFIRMED, OrderStatus.PACKED, OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.REFUNDED].includes(opts.status))
        steps.push({ from: OrderStatus.PENDING, to: OrderStatus.PAID });
      if ([OrderStatus.CONFIRMED, OrderStatus.PACKED, OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.REFUNDED].includes(opts.status))
        steps.push({ from: OrderStatus.PAID, to: OrderStatus.CONFIRMED });
      if ([OrderStatus.PACKED, OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.REFUNDED].includes(opts.status))
        steps.push({ from: OrderStatus.CONFIRMED, to: OrderStatus.PACKED });
      if ([OrderStatus.SHIPPED, OrderStatus.DELIVERED, OrderStatus.REFUNDED].includes(opts.status))
        steps.push({ from: OrderStatus.PACKED, to: OrderStatus.SHIPPED });
      if (opts.status === OrderStatus.DELIVERED || opts.status === OrderStatus.REFUNDED)
        steps.push({ from: OrderStatus.SHIPPED, to: OrderStatus.DELIVERED });
      if (opts.status === OrderStatus.REFUNDED)
        steps.push({ from: OrderStatus.DELIVERED, to: OrderStatus.REFUNDED });
      if (opts.status === OrderStatus.CANCELLED)
        steps.push({ from: OrderStatus.PENDING, to: OrderStatus.CANCELLED });
      for (const s of steps) {
        await historyRepo.save(historyRepo.create({ orderId: order.id, fromStatus: s.from, toStatus: s.to, actorId: opts.buyerId, note: '[SEED]' }));
      }
    }

    if (createSettlement) {
      await settlementsRepo.save(settlementsRepo.create({
        shopId: approvedShop.id, orderId: order.id, amount: money(subtotal), currency: 'TWD',
        status: opts.settlementStatus ?? SettlementStatus.PENDING_RECONCILE,
      }));
    }

    if (opts.withRma) {
      await rmaRepo.save(rmaRepo.create({
        orderId: order.id, buyerId: opts.buyerId, shopId: approvedShop.id,
        status: RmaStatus.REQUESTED, reason: '[SEED] defective unit — sample RMA',
        evidenceUrls: [], bankInfo: { bankName: 'VCB', accountNumber: '0123456789', accountName: 'SEED BUYER' },
        reviewerId: null, reviewNote: null, decidedAt: null,
      }));
    }

    const itemsDesc = opts.items.map(i => `${i.variant.sku}×${i.qty}`).join('+');
    const proofTag = opts.withProof || opts.escalated ? ' +proof' : '';
    const escTag = opts.escalated ? ' +escalated' : '';
    const eligTag = salesEligibleAt ? ' +eligible' : (opts.status === OrderStatus.DELIVERED ? ' +wait-7d' : '');
    console.log(`  ${opts.status.padEnd(12)} ${opts.code}  [${itemsDesc}]${opts.withRma ? ' +RMA' : ''}${createSettlement ? ' +settlement' : ''}${eligTag}${proofTag}${escTag}`);
    return order;
  }

  // Core buyer orders — OFF_PLATFORM primary (MOCK kept only for rare instant-pay demos)
  await createOrder({
    code: 'ORD-SEED-PENDING', buyerId: buyer.id, status: OrderStatus.PENDING,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] pending OFF_PLATFORM no bill — 3-day cancel demo',
    items: [{ variant: mouseVariant, qty: 1 }],
  });
  await createOrder({
    code: 'ORD-SEED-PROOF', buyerId: buyer.id, status: OrderStatus.PENDING,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] bill uploaded — seller confirm/reject',
    items: [{ variant: mouseVariant, qty: 1 }],
    withProof: true, proofUploadedAgoHours: 6,
  });
  await createOrder({
    code: 'ORD-SEED-ESCALATED', buyerId: buyer.id, status: OrderStatus.PENDING,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] bill waiting >48h — admin force-paid',
    items: [{ variant: kbVariant, qty: 1 }],
    withProof: true, proofUploadedAgoHours: 60, escalated: true,
  });
  await createOrder({
    code: 'ORD-SEED-PROOF-REJECT', buyerId: buyer.id, status: OrderStatus.PENDING,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] seller rejected bill — buyer can re-upload',
    items: [{ variant: mouseVariant, qty: 1 }],
    withProof: true, proofUploadedAgoHours: 12,
    rejectedReason: '[SEED] Amount mismatch — please re-upload',
  });
  await createOrder({
    code: 'ORD-SEED-PAID', buyerId: buyer.id, status: OrderStatus.PAID,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] paid OFF_PLATFORM — seller confirm → pack',
    items: [{ variant: mouseVariant, qty: 1 }], paidAgo: 1, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-CONFIRMED', buyerId: buyer.id, status: OrderStatus.CONFIRMED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] confirmed — pack next',
    items: [{ variant: kbVariant, qty: 1 }], paidAgo: 2, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-SHIPPED', buyerId: buyer.id, status: OrderStatus.SHIPPED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] shipped — deliver next',
    items: [{ variant: mouseVariant, qty: 2 }], paidAgo: 4, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-MULTI', buyerId: buyer.id, status: OrderStatus.PAID,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] multi-item order',
    items: [{ variant: mouseVariant, qty: 1 }, { variant: kbVariant, qty: 1 }],
    paidAgo: 1, withProof: true,
  });
  const deliveredOrder = await createOrder({
    code: 'ORD-SEED-DELIVERED', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] delivered 3d ago — RMA window open, NOT sales-eligible, no settlement',
    items: [{ variant: mouseVariant, qty: 1 }],
    withRma: true, withSettlement: false, paidAgo: 10, deliveredAgo: 3, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-WAIT-ELIG', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] paid+delivered, still inside 7-day return window — no commission / settlement',
    items: [{ variant: kbVariant, qty: 1 }],
    withSettlement: false, paidAgo: 5, deliveredAgo: 3, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-ELIGIBLE', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] sales-eligible — PENDING_RECONCILE leftover for new payout slip',
    items: [{ variant: mouseVariant, qty: 1 }],
    paidAgo: 20, deliveredAgo: 12, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-PAYOUT-PEND', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] sales-eligible — attach to PENDING reconcile slip (no wallet credit)',
    items: [{ variant: mouseVariant, qty: 2 }],
    paidAgo: 22, deliveredAgo: 14, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-PAYOUT-DONE', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] sales-eligible — COMPLETED payout (accounting only)',
    items: [{ variant: earVariant, qty: 1 }],
    paidAgo: 30, deliveredAgo: 20, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-REFERRAL', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] sales-eligible referral — subtotal>=2000, buyer has referrerId',
    items: [{ variant: pkgVariant, qty: 1 }],
    paidAgo: 20, deliveredAgo: 12, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-PKG', buyerId: buyer.id, status: OrderStatus.DELIVERED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] enrollment package — sales-eligible',
    items: [{ variant: pkgVariant, qty: 1 }],
    paidAgo: 25, deliveredAgo: 15, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-REFUNDED', buyerId: buyer.id, status: OrderStatus.REFUNDED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] refunded after eligibility — salesEligibleAt cleared, settlement VOIDED',
    items: [{ variant: mouseVariant, qty: 1 }],
    withSettlement: true, settlementStatus: SettlementStatus.VOIDED,
    paidAgo: 25, deliveredAgo: 18, withProof: true,
  });
  await createOrder({
    code: 'ORD-SEED-CANCELLED', buyerId: buyer.id, status: OrderStatus.CANCELLED,
    pm: PaymentMethod.OFF_PLATFORM,
    note: '[SEED] cancelled — unpaid / no bill',
    items: [{ variant: mouseVariant, qty: 1 }],
  });
  // Keep one MOCK order for legacy instant-pay path smoke
  await createOrder({
    code: 'ORD-SEED-MOCK', buyerId: buyer.id, status: OrderStatus.PAID,
    pm: PaymentMethod.MOCK,
    note: '[SEED] legacy MOCK instant PAID',
    items: [{ variant: mouseVariant, qty: 1 }], paidAgo: 1,
  });

  void deliveredOrder;
  // ── Step 8: Product Reviews ───────────────────────────────────────────────
  console.log('\n=== 8) Product reviews ===');
  const reviewSpecs: { email: string; sku: string; orderCode: string; rating: number; comment: string; reply?: boolean }[] = [
    { email: 'buyer@example.com',     sku: 'SEED-MOUSE-001', orderCode: 'ORD-SEED-DELIVERED', rating: 5, comment: '[SEED] Great mouse — snappy response', reply: true },
    { email: 'reviewer-a@example.com',sku: 'SEED-HUB-001',   orderCode: 'ORD-SEED-REV-HUB-A', rating: 5, comment: '[SEED] USB-C hub rock solid, all 7 ports work', reply: true },
    { email: 'reviewer-b@example.com',sku: 'SEED-CASE-001',  orderCode: 'ORD-SEED-REV-CASE-B',rating: 5, comment: '[SEED] Crystal clear, fits perfectly' },
    { email: 'reviewer-c@example.com',sku: 'SEED-MOUSE-001', orderCode: 'ORD-SEED-REV-MOUSE-C',rating: 4, comment: '[SEED] Comfortable grip, battery lasts days', reply: true },
    { email: 'reviewer-d@example.com',sku: 'SEED-KB-001',    orderCode: 'ORD-SEED-REV-KB-D',   rating: 5, comment: '[SEED] Clicky blues — love the RGB' },
    { email: 'reviewer-e@example.com',sku: 'SEED-HUB-001',   orderCode: 'ORD-SEED-REV-HUB-E',  rating: 4, comment: '[SEED] Works well with MacBook, gets a bit warm' },
    { email: 'reviewer-a@example.com',sku: 'SEED-CASE-001',  orderCode: 'ORD-SEED-REV-CASE-A', rating: 5, comment: '[SEED] Thin and protective — highly recommend' },
    { email: 'mlm-f1a@example.com',   sku: 'SEED-MOUSE-001', orderCode: 'ORD-SEED-REV-MLM-F1A',rating: 5, comment: '[SEED] Smooth tracking for daily work' },
  ];
  const reviewCounts = new Map<string, { sum: number; count: number }>();
  for (const rs of reviewSpecs) {
    const revBuyer = usersByEmail.get(rs.email);
    const variant  = skuToVariant.get(rs.sku);
    if (!revBuyer || !variant) { console.log(`  skip ${rs.orderCode}`); continue; }
    let order = await ordersRepo.findOne({ where: { code: rs.orderCode } });
    if (!order) {
      const lt = money(Number(variant.sellingPrice));
      order = await ordersRepo.save(ordersRepo.create({
        regionCode: 'TW', code: rs.orderCode, buyerId: revBuyer.id, shopId: approvedShop.id,
        status: OrderStatus.DELIVERED, subtotal: lt, shippingFee: '50.00', total: money(Number(lt)+50),
        currency: 'TWD', paymentMethod: PaymentMethod.OFF_PLATFORM, shippingAddress: seedAddr,
        note: '[SEED] review eligibility order', cancelReason: null, paidAt: new Date(), deliveredAt: new Date(),
        paymentProofUrl: PLACEHOLDER_IMG(`proof-${rs.orderCode}`),
        paymentProofUploadedAt: new Date(),
        paymentRejectedReason: null,
        paymentEscalatedAt: null,
      }));
      await orderItemsRepo.save(orderItemsRepo.create({
        orderId: order.id, variantId: variant.id, warehouseId: whHn.id,
        productId: variant.productId, sku: variant.sku,
        titleSnapshot: skuToProduct.get(rs.sku)?.title ?? rs.sku,
        imageSnapshot: firstImage(variant.images) ?? null,
        unitPrice: variant.sellingPrice, quantity: 1, lineTotal: lt,
      }));
    }
    const rev = await reviewsRepo.save(reviewsRepo.create({
      productId: variant.productId, shopId: approvedShop.id, buyerId: revBuyer.id,
      orderId: order.id, rating: rs.rating, comment: rs.comment, images: [],
      status: ReviewStatus.VISIBLE,
    }));
    if (rs.reply) {
      await repliesRepo.save(repliesRepo.create({
        reviewId: rev.id, sellerId: seller.id, body: '[SEED] Thank you for your feedback!',
      }));
    }
    const agg = reviewCounts.get(variant.productId) ?? { sum: 0, count: 0 };
    agg.sum += rs.rating; agg.count++;
    reviewCounts.set(variant.productId, agg);
    console.log(`  ${rs.rating}★ ${rs.sku.padEnd(16)} ${rs.email}${rs.reply ? ' +reply' : ''}`);
  }
  for (const [productId, agg] of reviewCounts) {
    await productsRepo.update({ id: productId }, { ratingAvg: (agg.sum / agg.count).toFixed(2), reviewCount: agg.count });
  }

  // ── Step 9: Marketing ─────────────────────────────────────────────────────
  console.log('\n=== 9) Marketing ===');
  const promoSeeds: (Partial<Promotion> & { name: string })[] = [
    { shopId: null, createdByUserId: admin.id, name: '[SEED] Platform 10% Summer Sale', type: PromotionType.PERCENT, discountValue: '10.00', code: null, budget: '5000.00', startAt: days(-7), endAt: days(30), scopeType: PromotionScope.PLATFORM, skus: [], categoryIds: [], status: PromotionStatus.ACTIVE, rejectionReason: null },
    { shopId: null, createdByUserId: admin.id, name: '[SEED] Free Shipping Nationwide',  type: PromotionType.FREE_SHIP, discountValue: '0.00', code: null, budget: null, startAt: days(-3), endAt: days(60), scopeType: PromotionScope.PLATFORM, skus: [], categoryIds: [], status: PromotionStatus.ACTIVE, rejectionReason: null },
    { shopId: null, createdByUserId: admin.id, name: '[SEED] Voucher SEED10OFF',          type: PromotionType.VOUCHER,   discountValue: '10.00', code: 'SEED10OFF', budget: '1000.00', startAt: days(-1), endAt: days(45), scopeType: PromotionScope.PLATFORM, skus: [], categoryIds: [], status: PromotionStatus.ACTIVE, rejectionReason: null },
    { shopId: null, createdByUserId: admin.id, name: '[SEED] Mouse $50 off',              type: PromotionType.FIXED,    discountValue: '50.00', code: null, budget: null, startAt: days(-2), endAt: days(20), scopeType: PromotionScope.TARGETED, skus: ['SEED-MOUSE-001'], categoryIds: [], status: PromotionStatus.ACTIVE, rejectionReason: null },
    { shopId: approvedShop.id, createdByUserId: seller.id, name: '[SEED] Seller audio 15%', type: PromotionType.PERCENT, discountValue: '15.00', code: null, budget: '500.00', startAt: days(1), endAt: days(40), scopeType: PromotionScope.TARGETED, skus: [], categoryIds: ['cat-audio'], status: PromotionStatus.PENDING, rejectionReason: null },
    { shopId: approvedShop.id, createdByUserId: seller.id, name: '[SEED] Rejected keyboard 50%', type: PromotionType.PERCENT, discountValue: '50.00', code: null, budget: null, startAt: days(-10), endAt: days(10), scopeType: PromotionScope.TARGETED, skus: ['SEED-KB-001'], categoryIds: [], status: PromotionStatus.REJECTED, rejectionReason: 'Discount too aggressive' },
    { shopId: null, createdByUserId: admin.id, name: '[SEED] Expired Lunar Sale',          type: PromotionType.PERCENT, discountValue: '20.00', code: null, budget: null, startAt: days(-60), endAt: days(-5), scopeType: PromotionScope.PLATFORM, skus: [], categoryIds: [], status: PromotionStatus.EXPIRED, rejectionReason: null },
  ];
  for (const p of promoSeeds) {
    const row = await promotionsRepo.save(promotionsRepo.create(p));
    console.log(`  promo ${row.status.padEnd(10)} ${row.type.padEnd(10)} ${row.name}`);
  }

  const bannerSeeds: (Partial<Banner> & { title: string })[] = [
    { title: '[SEED] Hero VI',    imageUrl: PLACEHOLDER_IMG('banner-vi'),    linkUrl: 'https://example.com/vi/sale', lang: BannerLang.VI, sortOrder: 0, isActive: true },
    { title: '[SEED] Hero EN',    imageUrl: PLACEHOLDER_IMG('banner-en'),    linkUrl: 'https://example.com/en/sale', lang: BannerLang.EN, sortOrder: 0, isActive: true },
    { title: '[SEED] Hero TW',    imageUrl: PLACEHOLDER_IMG('banner-tw'),    linkUrl: 'https://example.com/tw/sale', lang: BannerLang.TW, sortOrder: 0, isActive: true },
    { title: '[SEED] Inactive VI',imageUrl: PLACEHOLDER_IMG('banner-vi-off'),linkUrl: null, lang: BannerLang.VI, sortOrder: 1, isActive: false },
  ];
  for (const b of bannerSeeds) {
    await bannersRepo.save(bannersRepo.create(b));
    console.log(`  banner ${b.lang} active=${b.isActive}`);
  }

  const folder = await foldersRepo.save(foldersRepo.create({ name: '[SEED] Brand Kit 2026', description: 'Seed marketing assets' }));
  for (const a of [
    { fileName: 'poster-summer.png', fileUrl: PLACEHOLDER_IMG('mkt-poster'), contentType: 'image/png', sizeBytes: 102400 },
    { fileName: 'brand-guidelines.pdf', fileUrl: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf', contentType: 'application/pdf', sizeBytes: 13264 },
  ]) { await assetsRepo.save(assetsRepo.create({ folderId: folder.id, ...a })); }
  console.log(`  folder "${folder.name}" (2 assets)`);

  // ── Step 10: Finance configs + payouts ────────────────────────────────────
  console.log('\n=== 10) Finance configs + payouts ===');
  const activeCfg = await finConfigRepo.save(finConfigRepo.create({
    platformFeePercent: '5.0000', commissionPercent: '2.0000', gatewayName: 'SEED_STUB',
    apiKeyEnc: encryptFinanceSecret('seed-api-key'), secretKeyEnc: encryptFinanceSecret('seed-secret-key'),
    status: FinanceConfigStatus.ACTIVE, rejectionReason: null,
    createdByUserId: superAdmin.id, reviewedByUserId: accountant.id,
    reviewedAt: days(-14), activatedAt: days(-14),
  }));
  await finConfigRepo.save(finConfigRepo.create({
    platformFeePercent: '6.5000', commissionPercent: '3.0000', gatewayName: 'SEED_STUB_V2',
    apiKeyEnc: encryptFinanceSecret('pending-api-key'), secretKeyEnc: encryptFinanceSecret('pending-secret-key'),
    status: FinanceConfigStatus.PENDING_APPROVAL, rejectionReason: null,
    createdByUserId: superAdmin.id, reviewedByUserId: null, reviewedAt: null, activatedAt: null,
  }));
  await finConfigRepo.save(finConfigRepo.create({
    platformFeePercent: '8.0000', commissionPercent: '1.0000', gatewayName: 'SEED_REJECTED',
    apiKeyEnc: null, secretKeyEnc: null,
    status: FinanceConfigStatus.REJECTED, rejectionReason: 'Fee too high for current marketplace mix',
    createdByUserId: superAdmin.id, reviewedByUserId: accountant.id, reviewedAt: days(-20), activatedAt: null,
  }));
  console.log(`  config ACTIVE fee=${activeCfg.platformFeePercent}% + PENDING_APPROVAL + REJECTED`);

  const feePct = Number(activeCfg.platformFeePercent);

  async function attachPayout(orderCode: string, payoutStatus: PayoutStatus, settlStatus: SettlementStatus, gatewayRef?: string) {
    const order = await ordersRepo.findOne({ where: { code: orderCode } });
    if (!order) throw new Error(`Order ${orderCode} not found`);
    const settlement = await settlementsRepo.findOne({ where: { orderId: order.id } });
    if (!settlement) throw new Error(`Settlement for ${orderCode} not found`);
    const gross = Number(settlement.amount);
    const shipping = Number(order.shippingFee);
    const platformFee = (gross * feePct) / 100;
    const net = Math.max(0, gross - platformFee - shipping);
    const payout = await payoutsRepo.save(payoutsRepo.create({
      shopId: approvedShop.id, periodStart: days(-30), periodEnd: days(1),
      grossRevenue: money(gross), platformFee: money(platformFee),
      shippingFee: money(shipping), netAmount: money(net), currency: 'TWD',
      status: payoutStatus, rejectionReason: null, createdByUserId: accountant.id,
      approvedByUserId: payoutStatus === PayoutStatus.COMPLETED ? admin.id : null,
      completedAt: payoutStatus === PayoutStatus.COMPLETED ? days(-1) : null,
      gatewayRef: gatewayRef ?? null,
    }));
    await payoutItemsRepo.save(payoutItemsRepo.create({
      payoutId: payout.id, settlementId: settlement.id, orderId: order.id, amount: settlement.amount,
    }));
    settlement.status = settlStatus;
    await settlementsRepo.save(settlement);
    console.log(`  payout ${payoutStatus.padEnd(12)} ${orderCode}  net=${money(net)}`);
  }

  await attachPayout('ORD-SEED-PAYOUT-PEND', PayoutStatus.PENDING,   SettlementStatus.INCLUDED_IN_PAYOUT);
  await attachPayout('ORD-SEED-PAYOUT-DONE', PayoutStatus.COMPLETED, SettlementStatus.PAID_OUT, 'STUB-SEED-001');
  const pendingReconcile = await settlementsRepo.count({ where: { shopId: approvedShop.id, status: SettlementStatus.PENDING_RECONCILE } });
  console.log(`  settlements PENDING_RECONCILE remaining=${pendingReconcile}`);
  console.log('  note: seller payout approve = accounting only (no wallet credit)');

  // Period marks (commission paid + platform fee collected) — accounting flags
  const prev = new Date();
  prev.setUTCMonth(prev.getUTCMonth() - 1);
  const prevYm = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, '0')}`;
  await commissionPeriodMarksRepo.save(
    commissionPeriodMarksRepo.create({
      yearMonth: prevYm,
      markedAt: days(-2),
      markedBy: accountant.id,
      note: '[SEED] commission period marked paid (accounting only)',
    }),
  );
  await platformFeePeriodMarksRepo.save(
    platformFeePeriodMarksRepo.create({
      shopId: approvedShop.id,
      yearMonth: prevYm,
      markedAt: days(-2),
      markedBy: accountant.id,
      note: '[SEED] platform fee collected for shop + period',
    }),
  );
  console.log(`  period marks: commission ${prevYm} + fee shop=${approvedShop.name}`);

  // ── Step 11: MLM tree + Wallets ───────────────────────────────────────────
  console.log('\n=== 11) MLM tree + Wallets ===');
  const pinHash = await hashPassword('123456');

  // Set up tree: mlm-root(rank5) → f1a(rank3), f1b(rank1), buyer(rank1); f1a → f2(rank1)
  const mlmUsers: { user: User; referrer: User | null; rank: number; code: string; balance: string }[] = [
    { user: mlmRoot, referrer: null,      rank: 5, code: 'MLMROOT1', balance: '500.00' },
    { user: mlmF1a,  referrer: mlmRoot,   rank: 3, code: 'MLMF1A001', balance: '250.00' },
    { user: mlmF1b,  referrer: mlmRoot,   rank: 1, code: 'MLMF1B001', balance: '50.00'  },
    { user: mlmF2,   referrer: mlmF1a,    rank: 1, code: 'MLMF2X001', balance: '0.00'   },
    { user: buyer,   referrer: mlmRoot,   rank: 1, code: seedReferralCode(buyer.email), balance: '100.00' },
  ];
  for (const m of mlmUsers) {
    m.user.referrerId = m.referrer?.id ?? null;
    m.user.mlmRank = m.rank;
    m.user.referralCode = m.code;
    m.user.walletPinHash = pinHash;
    await usersRepo.save(m.user);
    await buildClosure(closureRepo, m.user.id, m.referrer?.id ?? null);
    await ensureWallet(walletsRepo, m.user.id, m.balance);
    console.log(`  ${m.user.email.padEnd(30)} rank=${m.rank} referrer=${m.referrer?.email ?? 'root'} wallet=${m.balance}`);
  }
  // Wallets for staff/admin (for wallet-notify tests)
  for (const u of [seller, accountant, superAdmin]) {
    await ensureWallet(walletsRepo, u.id, '0.00');
  }

  // ── Step 12: MLM rank configs ─────────────────────────────────────────────
  console.log('\n=== 12) MLM rank configs ===');
  for (const r of DEFAULT_RANK_CONFIGS) {
    const existing = await ranksRepo.findOne({ where: { rank: r.rank } });
    if (existing) { Object.assign(existing, { ...r, isActive: true }); await ranksRepo.save(existing); }
    else await ranksRepo.save(ranksRepo.create({ ...r, isActive: true }));
  }
  console.log(`  seeded ${DEFAULT_RANK_CONFIGS.length} rank configs`);

  // ── Step 13: Commission ledger — referral for delivered orders ────────────
  console.log('\n=== 13) Commission ledger (referral demo → PTS) ===');
  // buyer's referrerId = mlmRoot; ORD-SEED-REFERRAL subtotal = 2000 TWD (PKG-GOLD)
  const fxUsd = FX_SEED_RATES.USD;
  const refOrder = await ordersRepo.findOne({ where: { code: 'ORD-SEED-REFERRAL' } });
  if (refOrder) {
    const base = Number(refOrder.subtotal);
    if (base >= REFERRAL_MIN_ORDER_SUBTOTAL_TWD) {
      const rate = resolveReferralRate(mlmRoot.mlmRank, mlmRoot.referralRateOverride);
      const payoutTwd = Number((base * rate).toFixed(2));
      const points = convertCommissionTwdToPoints(payoutTwd, fxUsd);
      const ikey = `REFERRAL:${refOrder.id}`;
      const existing = await commRepo.findOne({ where: { idempotencyKey: ikey } });
      if (!existing && payoutTwd > 0) {
        const hold = isCommissionPayoutHeld();
        const pointsMeta = {
          gate: 'order_subtotal',
          minSubtotal: REFERRAL_MIN_ORDER_SUBTOTAL_TWD,
          seed: true,
          payoutAmountTwd: payoutTwd,
          points,
          fxRateTwdUsd: fxUsd,
          pointUsdValue: POINT_USD_VALUE,
          currency: 'PTS' as const,
        };
        if (hold) {
          await commRepo.save(commRepo.create({
            type: CommissionType.REFERRAL, beneficiaryUserId: mlmRoot.id,
            beneficiaryRank: mlmRoot.mlmRank, sourceOrderId: refOrder.id, sourceBuyerId: buyer.id,
            branchRootUserId: null, periodYearMonth: null,
            baseAmount: money(base), ratePercent: money(rate * 100),
            payoutAmount: money(payoutTwd), status: CommissionLedgerStatus.PENDING,
            walletTxId: null, idempotencyKey: ikey,
            meta: { ...pointsMeta, reason: 'COMMISSION_PAYOUT_HOLD' },
            creditedAt: null,
          }));
          console.log(`  PENDING REFERRAL ${money(payoutTwd)} TWD → ${points} PTS → mlm-root (HOLD=true)`);
        } else {
          const rootWallet = await walletsRepo.findOne({ where: { userId: mlmRoot.id } });
          if (rootWallet) {
            rootWallet.availableBalance = money(Number(rootWallet.availableBalance) + points);
            rootWallet.currency = WALLET_CURRENCY_PTS;
            await walletsRepo.save(rootWallet);
            const tx = await txsRepo.save(txsRepo.create({
              walletId: rootWallet.id, userId: mlmRoot.id, direction: WalletTxDirection.IN,
              reason: WalletTxReason.REFERRAL, amount: money(points),
              availableAfter: rootWallet.availableBalance, frozenAfter: rootWallet.frozenBalance,
              counterpartyUserId: null, refType: 'commission_ledger', refId: null,
              meta: { ...pointsMeta, orderId: refOrder.id },
            }));
            const comm = await commRepo.save(commRepo.create({
              type: CommissionType.REFERRAL, beneficiaryUserId: mlmRoot.id,
              beneficiaryRank: mlmRoot.mlmRank, sourceOrderId: refOrder.id, sourceBuyerId: buyer.id,
              branchRootUserId: null, periodYearMonth: null,
              baseAmount: money(base), ratePercent: money(rate * 100),
              payoutAmount: money(payoutTwd), status: CommissionLedgerStatus.CREDITED,
              walletTxId: tx.id, idempotencyKey: ikey,
              meta: pointsMeta,
              creditedAt: new Date(),
            }));
            tx.refId = comm.id; await txsRepo.save(tx);
            console.log(`  CREDITED REFERRAL ${money(payoutTwd)} TWD → ${points} PTS → mlm-root`);
          }
        }
      } else if (existing) {
        console.log(`  REFERRAL already credited — skip`);
      } else {
        console.log(`  REFERRAL payout=0 — skip`);
      }
    } else {
      console.log(`  ORD-SEED-REFERRAL subtotal ${base} < ${REFERRAL_MIN_ORDER_SUBTOTAL_TWD} — skip`);
    }
  }

  // ── Step 14: Compliance demo (audit + DSAR + backup) ─────────────────────
  console.log('\n=== 14) Compliance ===');
  await auditRepo.save(auditRepo.create({
    level: 'info', action: 'admin.platform_staff.create', outcome: 'success',
    actorId: admin.id, actorEmail: admin.email, actorIp: '127.0.0.1',
    resourceType: 'user', resourceId: usersByEmail.get('pending.admin@example.com')?.id ?? null,
    beforeJson: null, afterJson: { status: UserStatus.PENDING, pendingRoles: [UserRole.ADMIN] },
    reason: null, meta: { seed: true },
  }));
  await auditRepo.save(auditRepo.create({
    level: 'info', action: 'inventory.slip.create', outcome: 'success',
    actorId: seller.id, actorEmail: seller.email, actorIp: '127.0.0.1',
    resourceType: 'inventory_slip', resourceId: null,
    beforeJson: null, afterJson: { code: 'PN-SEED-003', type: 'IN' },
    reason: null, meta: { seed: true },
  }));
  await dsarRepo.save(dsarRepo.create({
    targetUserId: buyer.id, status: DsarRequestStatus.APPROVED,
    createdBy: buyer.id, source: DsarRequestSource.BUYER_SELF,
    approvedBy: admin.id, executedBy: null,
    note: '[SEED] DSAR approved — awaiting Super Admin execute',
  }));
  await backupRepo.save(backupRepo.create({
    backupType: BackupType.FULL, status: BackupStatus.SUCCESS,
    storageKey: 'backups/seed/mq-seed-backup.zip', fileName: 'mq-seed-backup.zip',
    fileSize: '1024', checksum: '0'.repeat(64), progress: 100,
    postgresVersion: 'seed', startedAt: new Date(), finishedAt: new Date(),
    createdBy: superAdmin.id, error: null,
  }));
  console.log('  audit_logs, DSAR APPROVED, backup stub seeded');

  // ── Step 15: UCASE commission seed ────────────────────────────────────────
  await seedUcaseCommission({
    dataSource, hashPassword, defaultPassword,
    shopId: approvedShop.id, variant: mouseVariant, warehouseId: whHn.id,
  });

  // ── Done ──────────────────────────────────────────────────────────────────
  console.log('\n═══════════════════════ SEED COMPLETE ═══════════════════════');
  if (process.env.NODE_ENV === 'production') {
    console.log('Accounts seeded. Passwords are not logged in production.');
  } else {
    console.log(`Default password : ${defaultPassword}`);
    console.log(`Admin            : ${adminEmail} / ${adminPassword}`);
  }
  console.log(`
┌─ Flow accounts ───────────────────────────────────────────────────────────┐
│ buyer@example.com              BUYER — referred by mlm-root (rank5)       │
│ buyer-pending@example.com      BUYER — shop PENDING                       │
│ buyer-rejected@example.com     BUYER — shop REJECTED                      │
│ seller@example.com             SELLER — shop APPROVED (KHO-HN, KHO-HCM)  │
│ seller-suspended@example.com   SELLER — shop SUSPENDED                    │
│ locked@example.com             LOCKED account                             │
│ pending.admin@example.com      PENDING platform ADMIN                     │
│ warehouse@example.com          WAREHOUSE staff → Seed Electronics Store   │
│ cs@example.com                 CS → Seed Electronics Store                │
│ accountant@example.com         ACCOUNTANT                                 │
│ superadmin@example.com         SUPER_ADMIN                                │
│ mlm-root@example.com           rank=5  code=MLMROOT1  wallet=500 PTS+referral │
│ mlm-f1a@example.com            rank=3  under mlm-root wallet=250 PTS          │
│ mlm-f1b@example.com            rank=1  under mlm-root wallet=50 PTS           │
│ mlm-f2@example.com             rank=1  under f1a                              │
└───────────────────────────────────────────────────────────────────────────┘

┌─ Orders smoke (OFF_PLATFORM) ──────────────────────────────────────────────┐
│ ORD-SEED-PENDING       PENDING no bill — 3-day cancel demo                 │
│ ORD-SEED-PROOF         PENDING +bill — seller confirm/reject               │
│ ORD-SEED-ESCALATED     PENDING +bill escalated — admin force-paid          │
│ ORD-SEED-PROOF-REJECT  PENDING rejected bill — re-upload                   │
│ ORD-SEED-PAID          PAID — pack next                                    │
│ ORD-SEED-CONFIRMED     CONFIRMED — pack next                               │
│ ORD-SEED-SHIPPED       SHIPPED — deliver next                              │
│ ORD-SEED-MULTI         PAID multi-item                                     │
│ ORD-SEED-DELIVERED     DELIVERED 3d +RMA — NOT eligible, no settlement     │
│ ORD-SEED-WAIT-ELIG     DELIVERED 3d paid — wait 7d, no settlement          │
│ ORD-SEED-ELIGIBLE      sales-eligible + PENDING_RECONCILE (new payout)     │
│ ORD-SEED-PAYOUT-*      eligible + reconcile / accounting payout            │
│ ORD-SEED-REFERRAL      sales-eligible referral → PTS                       │
│ ORD-SEED-REFUNDED      REFUNDED — settlement VOIDED                        │
│ ORD-SEED-MOCK          legacy MOCK instant PAID                            │
│ Shop bankInfo          required on all seed shops (checkout STK)           │
│ Period marks           prev month commission + fee for approved shop       │
└───────────────────────────────────────────────────────────────────────────┘

┌─ Inventory quick-test ─────────────────────────────────────────────────────┐
│ GET  /inventory/warehouses           → KHO-HN, KHO-HCM                    │
│ GET  /inventory/slips?status=PENDING → PN-SEED-003, 004, 005               │
│ POST /admin/inventory/slips/:id/approve|reject                             │
│ PN-SEED-005: ADJUST_OUT qty=500 → 422 INSUFFICIENT_STOCK on approve        │
│ GET  /products/listing               → stock from warehouse_inventories    │
└───────────────────────────────────────────────────────────────────────────┘

┌─ Finance smoke ────────────────────────────────────────────────────────────┐
│ GET  /admin/finance/configs          → ACTIVE + PENDING_APPROVAL + REJECTED│
│ GET  /admin/payouts                  → PENDING + COMPLETED (recon only)    │
│ GET  /admin/commission/periods       → prev month marked paid              │
│ GET  /admin/finance/fee-periods      → shop fee collected                  │
└───────────────────────────────────────────────────────────────────────────┘

┌─ Marketing smoke ──────────────────────────────────────────────────────────┐
│ GET  /public/banners?lang=VI|EN|TW                                         │
│ GET  /admin/promotions               → ACTIVE/PENDING/REJECTED/EXPIRED     │
│ Voucher code: SEED10OFF                                                    │
│ GET  /admin/marketing/folders        → Brand Kit + assets                  │
└───────────────────────────────────────────────────────────────────────────┘

┌─ Reviews smoke ────────────────────────────────────────────────────────────┐
│ GET  /products/:id/reviews                                                 │
│ GET  /reviews/featured?minRating=4   → 5★ reviews with seller replies      │
│ POST /products/:id/reviews           → verified purchase only              │
│ Wallet PIN (all MLM users): 123456 — balances in PTS                       │
└───────────────────────────────────────────────────────────────────────────┘
`);

  console.log('\n=== Seeding Enriched Mock Products ===');
  await seedMockProducts(dataSource);

  await dataSource.destroy();
  console.log('Done.');
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exitCode = 1;
});
