import 'dotenv/config';
import * as argon2 from 'argon2';
import { createCipheriv, randomBytes } from 'crypto';
import { DataSource, Like, Repository } from 'typeorm';
import { BannerLang } from '../common/constants/banner-lang';
import { FinanceConfigStatus } from '../common/constants/finance-config-status';
import { InventorySlipStatus } from '../common/constants/inventory-slip-status';
import { InventorySlipType } from '../common/constants/inventory-slip-type';
import { InventoryTransferStatus } from '../common/constants/inventory-transfer-status';
import { OrderStatus } from '../common/constants/order-status';
import { PaymentMethod } from '../common/constants/payment-method';
import { PayoutStatus } from '../common/constants/payout-status';
import { ProductStatus } from '../common/constants/product-status';
import { PromotionScope } from '../common/constants/promotion-scope';
import { PromotionStatus } from '../common/constants/promotion-status';
import { PromotionType } from '../common/constants/promotion-type';
import { RmaStatus } from '../common/constants/rma-status';
import { SettlementStatus } from '../common/constants/settlement-status';
import { ShopStatus } from '../common/constants/shop-status';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import { FinanceConfig } from '../modules/finance/entities/finance-config.entity';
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
import { OrderItem } from '../modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from '../modules/orders/entities/order-status-history.entity';
import { Order } from '../modules/orders/entities/order.entity';
import { RmaRequest } from '../modules/orders/entities/rma-request.entity';
import { SellerSettlement } from '../modules/orders/entities/seller-settlement.entity';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { ProductReview } from '../modules/reviews/entities/product-review.entity';
import { ProductReviewReply } from '../modules/reviews/entities/product-review-reply.entity';
import { ReviewStatus } from '../common/constants/review-status';
import { Shop } from '../modules/shops/entities/shop.entity';
import { User } from '../modules/users/entities/user.entity';
import {
  DsarRequest,
  DsarRequestSource,
  DsarRequestStatus,
} from '../modules/users/entities/dsar-request.entity';
import { AuditLog } from '../infra/logging/audit-log.entity';
import {
  Backup,
  BackupStatus,
  BackupType,
} from '../modules/backups/entities/backup.entity';
import { Wallet } from '../modules/wallet/entities/wallet.entity';
import { WalletTransaction } from '../modules/wallet/entities/wallet-transaction.entity';
import { PayoutRequest } from '../modules/wallet/entities/payout-request.entity';
import { MlmClosure } from '../modules/mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../modules/mlm/entities/mlm-rank-config.entity';
import { CommissionLedger } from '../modules/commission/entities/commission-ledger.entity';
import { MonthlyVolumeSnapshot } from '../modules/commission/entities/monthly-volume-snapshot.entity';
import { DEFAULT_RANK_CONFIGS } from '../modules/mlm/mlm-rank-config.service';
import { WALLET_CURRENCY_TWD } from '../common/constants/wallet.constants';
import { seedUcaseCommission } from './seed-ucase-commission';

/** Marker on seed slips so re-runs replace them cleanly. */
const SEED_NOTE = '[SEED]';

/** AES-256-GCM — same format as FinanceCryptoService (iv.tag.ciphertext base64). */
function encryptFinanceSecret(plain: string): string {
  const hex =
    process.env.FINANCE_ENCRYPTION_KEY ??
    '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const key = Buffer.from(hex, 'hex');
  if (key.length !== 32) {
    throw new Error(
      'FINANCE_ENCRYPTION_KEY must be 32 bytes (64 hex characters)',
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return [
    iv.toString('base64'),
    tag.toString('base64'),
    encrypted.toString('base64'),
  ].join('.');
}

interface SeedUser {
  email: string;
  password: string;
  fullName: string;
  roles: UserRole[];
  status?: UserStatus;
  shopId?: string | null;
  pendingRoles?: UserRole[] | null;
}

function resolveAdminPassword(): string {
  const raw = process.env.SEED_ADMIN_PASSWORD ?? 'Admin123!';
  return raw.replace(/^"|"$/g, '');
}

function resolveDefaultPassword(): string {
  const raw = process.env.SEED_DEFAULT_PASSWORD ?? 'Seed123456!';
  return raw.replace(/^"|"$/g, '');
}

async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

function buildSeedUsers(): SeedUser[] {
  const defaultPassword = resolveDefaultPassword();
  const adminEmail = (
    process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com'
  ).toLowerCase();
  const adminPassword = resolveAdminPassword();

  return [
    {
      email: 'buyer@example.com',
      password: defaultPassword,
      fullName: 'Seed Buyer',
      roles: [UserRole.BUYER],
    },
    {
      email: 'buyer-pending@example.com',
      password: defaultPassword,
      fullName: 'Buyer Pending Shop',
      roles: [UserRole.BUYER],
    },
    {
      email: 'buyer-rejected@example.com',
      password: defaultPassword,
      fullName: 'Buyer Rejected Shop',
      roles: [UserRole.BUYER],
    },
    {
      email: 'seller@example.com',
      password: defaultPassword,
      fullName: 'Seed Seller',
      roles: [UserRole.BUYER, UserRole.SELLER],
    },
    {
      email: 'seller-suspended@example.com',
      password: defaultPassword,
      fullName: 'Suspended Seller',
      roles: [UserRole.BUYER, UserRole.SELLER],
    },
    {
      email: 'warehouse@example.com',
      password: defaultPassword,
      fullName: 'Seed Warehouse Staff',
      roles: [UserRole.WAREHOUSE],
    },
    {
      email: 'cs@example.com',
      password: defaultPassword,
      fullName: 'Seed CS Staff',
      roles: [UserRole.CS],
    },
    {
      email: 'accountant@example.com',
      password: defaultPassword,
      fullName: 'Seed Accountant',
      roles: [UserRole.ACCOUNTANT],
    },
    {
      email: adminEmail,
      password: adminPassword,
      fullName: 'Seed Admin',
      roles: [UserRole.ADMIN],
    },
    {
      email: 'superadmin@example.com',
      password: defaultPassword,
      fullName: 'Seed Super Admin',
      roles: [UserRole.SUPER_ADMIN],
    },
    {
      email: 'locked@example.com',
      password: defaultPassword,
      fullName: 'Locked Buyer',
      roles: [UserRole.BUYER],
      status: UserStatus.LOCKED,
    },
    {
email: 'pending.admin@example.com',
      password: defaultPassword,
      fullName: 'Pending Platform Admin',
      roles: [],
      pendingRoles: [UserRole.ADMIN],
      status: UserStatus.PENDING,
    },
    {
      email: 'mlm-root@example.com',
      password: defaultPassword,
      fullName: 'MLM Root (Rank 5)',
      roles: [UserRole.BUYER],
    },
    {
      email: 'mlm-f1a@example.com',
      password: defaultPassword,
      fullName: 'MLM F1 A',
      roles: [UserRole.BUYER],
    },
    {
      email: 'mlm-f1b@example.com',
      password: defaultPassword,
      fullName: 'MLM F1 B',
      roles: [UserRole.BUYER],
    },
    {
      email: 'mlm-f2@example.com',
      password: defaultPassword,
      fullName: 'MLM F2 under F1A',
      roles: [UserRole.BUYER],
    },
    {
      email: 'reviewer-a@example.com',
      password: defaultPassword,
      fullName: 'Reviewer Anna',
      roles: [UserRole.BUYER],
    },
    {
      email: 'reviewer-b@example.com',
      password: defaultPassword,
      fullName: 'Reviewer Ben',
      roles: [UserRole.BUYER],
    },
    {
      email: 'reviewer-c@example.com',
      password: defaultPassword,
      fullName: 'Reviewer Chi',
      roles: [UserRole.BUYER],
    },
    {
      email: 'reviewer-d@example.com',
      password: defaultPassword,
      fullName: 'Reviewer Dana',
      roles: [UserRole.BUYER],
    },
    {
      email: 'reviewer-e@example.com',
      password: defaultPassword,
      fullName: 'Reviewer Evan',
      roles: [UserRole.BUYER],
    },
  ];
}

type SeedCategory = {
  slug: string;
  name: string;
  nameVi: string;
  nameTw: string;
  /** Parent category slug (omit for root). */
  parentSlug?: string;
};

/**
 * Root + child categories. Products should prefer leaf `cat-{slug}` ids.
 * Order: parents first, then children (seed loop is sequential).
 */
const CATEGORIES: SeedCategory[] = [
  // —— Electronics ——
  { slug: 'electronics', name: 'Electronics', nameVi: 'Điện tử', nameTw: '電子產品' },
  {
    slug: 'phones-accessories',
    name: 'Phones & Accessories',
    nameVi: 'Điện thoại & phụ kiện',
    nameTw: '手機與配件',
    parentSlug: 'electronics',
  },
  {
    slug: 'computers-peripherals',
    name: 'Computers & Peripherals',
    nameVi: 'Máy tính & linh kiện',
    nameTw: '電腦與周邊',
    parentSlug: 'electronics',
  },
  {
    slug: 'audio',
    name: 'Audio',
    nameVi: 'Âm thanh',
    nameTw: '音響設備',
    parentSlug: 'electronics',
  },
  // —— Fashion ——
  { slug: 'fashion', name: 'Fashion', nameVi: 'Thời trang', nameTw: '時尚' },
  {
    slug: 'men-fashion',
    name: 'Men',
    nameVi: 'Nam',
    nameTw: '男裝',
    parentSlug: 'fashion',
  },
  {
    slug: 'women-fashion',
    name: 'Women',
    nameVi: 'Nữ',
    nameTw: '女裝',
    parentSlug: 'fashion',
  },
  {
    slug: 'footwear',
    name: 'Footwear',
    nameVi: 'Giày dép',
    nameTw: '鞋類',
    parentSlug: 'fashion',
  },
  // —— Home ——
  { slug: 'home-living', name: 'Home & Living', nameVi: 'Nhà cửa & đời sống', nameTw: '居家生活' },
  {
    slug: 'furniture',
    name: 'Furniture',
    nameVi: 'Nội thất',
    nameTw: '傢俱',
    parentSlug: 'home-living',
  },
  {
    slug: 'lighting',
    name: 'Lighting',
    nameVi: 'Đèn & chiếu sáng',
    nameTw: '燈飾照明',
    parentSlug: 'home-living',
  },
  {
    slug: 'kitchen',
    name: 'Kitchen',
    nameVi: 'Nhà bếp',
    nameTw: '廚房用品',
    parentSlug: 'home-living',
  },
  // —— Beauty ——
  { slug: 'beauty', name: 'Beauty', nameVi: 'Làm đẹp', nameTw: '美妝' },
  {
    slug: 'skincare',
    name: 'Skincare',
    nameVi: 'Chăm sóc da',
    nameTw: '護膚',
    parentSlug: 'beauty',
  },
  {
    slug: 'makeup',
    name: 'Makeup',
    nameVi: 'Trang điểm',
    nameTw: '彩妝',
    parentSlug: 'beauty',
  },
  // —— Toys ——
  { slug: 'toys', name: 'Toys', nameVi: 'Đồ chơi', nameTw: '玩具' },
  {
    slug: 'building-toys',
    name: 'Building Sets',
    nameVi: 'Lắp ráp',
    nameTw: '積木組合',
    parentSlug: 'toys',
  },
  {
    slug: 'outdoor-toys',
    name: 'Outdoor Toys',
    nameVi: 'Ngoài trời',
    nameTw: '戶外玩具',
    parentSlug: 'toys',
  },
  // —— Sports ——
  { slug: 'sports', name: 'Sports & Outdoors', nameVi: 'Thể thao & ngoài trời', nameTw: '運動與戶外' },
  {
    slug: 'fitness',
    name: 'Fitness',
    nameVi: 'Thể hình',
    nameTw: '健身',
    parentSlug: 'sports',
  },
  {
    slug: 'camping',
    name: 'Camping',
    nameVi: 'Cắm trại',
    nameTw: '露營',
    parentSlug: 'sports',
  },
  // —— Books ——
  { slug: 'books', name: 'Books', nameVi: 'Sách', nameTw: '書籍' },
  {
    slug: 'fiction',
    name: 'Fiction',
    nameVi: 'Văn học',
    nameTw: '小說',
    parentSlug: 'books',
  },
  {
    slug: 'education-books',
    name: 'Education',
    nameVi: 'Giáo dục',
    nameTw: '教育',
    parentSlug: 'books',
  },
  // —— Groceries ——
  { slug: 'groceries', name: 'Groceries', nameVi: 'Thực phẩm', nameTw: '食品雜貨' },
  {
    slug: 'snacks',
    name: 'Snacks',
    nameVi: 'Đồ ăn vặt',
    nameTw: '零食',
    parentSlug: 'groceries',
  },
  {
    slug: 'beverages',
    name: 'Beverages',
    nameVi: 'Đồ uống',
    nameTw: '飲料',
    parentSlug: 'groceries',
  },
];

const PLACEHOLDER_IMG = (label: string) =>
  `https://placehold.co/800x800/png?text=${encodeURIComponent(label)}`;

function firstImage(images: string[] | null | undefined): string | null {
  const url = images?.[0]?.trim();
  return url ? url : null;
}

/** Unique-ish 8-char code from email local-part (prefer suffix so reviewer-a/b differ). */
function seedReferralCodeFromEmail(email: string): string {
  const local = email
    .split('@')[0]
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase();
  if (local.length <= 8) {
    return local.padEnd(8, '0');
  }
  return local.slice(-8);
}

async function upsertUser(
  repo: Repository<User>,
  item: SeedUser,
): Promise<User> {
  const email = item.email.toLowerCase();
  const existing = await repo.findOne({ where: { email } });
  const passwordHash = await hashPassword(item.password);
  const status = item.status ?? UserStatus.ACTIVE;

  if (existing) {
    existing.passwordHash = passwordHash;
    existing.fullName = item.fullName;
    existing.roles = item.roles;
    existing.status = status;
    existing.pendingRoles = item.pendingRoles ?? null;
    if (item.shopId !== undefined) {
      existing.shopId = item.shopId;
    }
    if (!existing.referralCode) {
      existing.referralCode = seedReferralCodeFromEmail(email);
    }
    return repo.save(existing);
  }

  return repo.save(
    repo.create({
      email,
      passwordHash,
      fullName: item.fullName,
      avatarUrl: null,
      status,
      roles: item.roles,
      pendingRoles: item.pendingRoles ?? null,
      shopId: item.shopId ?? null,
      referrerId: null,
      referralCode: seedReferralCodeFromEmail(email),
      walletPinHash: null,
      mlmRank: 1,
      consecutiveQualifyingMonths: 0,
    }),
  );
}

async function upsertShop(
  repo: Repository<Shop>,
  data: Partial<Shop> & {
    ownerId: string;
    name: string;
    taxId: string;
    countryCode: string;
    documentUrl: string;
    status: ShopStatus;
  },
): Promise<Shop> {
  const existing = await repo.findOne({ where: { ownerId: data.ownerId } });
  if (existing) {
    Object.assign(existing, {
      name: data.name,
      taxId: data.taxId,
      countryCode: data.countryCode,
      documentUrl: data.documentUrl,
      status: data.status,
      rejectionReason: data.rejectionReason ?? null,
      violationFlag: data.violationFlag ?? false,
      isSuspended: data.isSuspended ?? false,
      logoUrl: data.logoUrl ?? null,
      bannerUrl: data.bannerUrl ?? null,
    });
    return repo.save(existing);
  }

  return repo.save(
    repo.create({
      ownerId: data.ownerId,
      name: data.name,
      taxId: data.taxId,
      countryCode: data.countryCode,
      documentUrl: data.documentUrl,
      logoUrl: data.logoUrl ?? null,
      bannerUrl: data.bannerUrl ?? null,
      status: data.status,
      rejectionReason: data.rejectionReason ?? null,
      violationFlag: data.violationFlag ?? false,
      isSuspended: data.isSuspended ?? false,
    }),
  );
}

async function upsertCategory(
  repo: Repository<Category>,
  item: SeedCategory,
): Promise<Category> {
  const id = `cat-${item.slug}`;
  const parentId = item.parentSlug ? `cat-${item.parentSlug}` : null;
  const existing = await repo.findOne({ where: { id } });
  if (existing) {
    existing.slug = item.slug;
    existing.name = item.name;
    existing.nameVi = item.nameVi;
    existing.nameTw = item.nameTw;
    existing.parentId = parentId;
    return repo.save(existing);
  }
  return repo.save(
    repo.create({
      id,
      slug: item.slug,
      name: item.name,
      nameVi: item.nameVi,
      nameTw: item.nameTw,
      parentId,
    }),
  );
}

async function upsertProductByTitle(
  repo: Repository<Product>,
  data: {
    shopId: string;
    title: string;
    description: string;
    categoryId: string;
    images: string[];
    attributes: Record<string, unknown> | null;
    status: ProductStatus;
    rejectionReason?: string | null;
  },
): Promise<Product> {
  const existing = await repo.findOne({
    where: { shopId: data.shopId, title: data.title },
  });
  if (existing) {
    Object.assign(existing, {
      description: data.description,
      categoryId: data.categoryId,
      images: data.images,
      attributes: data.attributes,
      status: data.status,
      rejectionReason: data.rejectionReason ?? null,
    });
    return repo.save(existing);
  }

  return repo.save(
    repo.create({
      shopId: data.shopId,
      title: data.title,
      description: data.description,
      categoryId: data.categoryId,
      images: data.images,
      attributes: data.attributes,
      status: data.status,
      rejectionReason: data.rejectionReason ?? null,
    }),
  );
}

async function upsertWarehouse(
  repo: Repository<Warehouse>,
  data: { shopId: string; code: string; address: string | null },
): Promise<Warehouse> {
  const existing = await repo.findOne({
    where: { shopId: data.shopId, code: data.code },
  });
  if (existing) {
    existing.address = data.address;
    return repo.save(existing);
  }
  return repo.save(
    repo.create({
      shopId: data.shopId,
      code: data.code,
      address: data.address,
    }),
  );
}

async function upsertVariant(
  repo: Repository<Variant>,
  data: {
    shopId: string;
    productId: string;
    sku: string;
    sellingPrice: string;
    options?: Record<string, string> | null;
    images?: string[];
    costPrice: string | null;
    isEnrollmentPackage: boolean;
  },
): Promise<Variant> {
  const existing = await repo.findOne({
    where: { shopId: data.shopId, sku: data.sku },
  });
  if (existing) {
    existing.productId = data.productId;
    existing.sellingPrice = data.sellingPrice;
    existing.options = data.options ?? null;
    existing.images = data.images ?? [];
    existing.costPrice = data.costPrice;
    existing.isEnrollmentPackage = data.isEnrollmentPackage;
    return repo.save(existing);
  }
  return repo.save(
    repo.create({
      shopId: data.shopId,
      productId: data.productId,
      sku: data.sku,
      sellingPrice: data.sellingPrice,
      options: data.options ?? null,
      images: data.images ?? [],
      costPrice: data.costPrice,
      isEnrollmentPackage: data.isEnrollmentPackage,
    }),
  );
}

/**
 * Replace all seed slips + items + ledger rows for a shop (idempotent re-seed).
 */
async function resetSeedSlipsAndLedger(
  slipsRepo: Repository<InventorySlip>,
  itemsRepo: Repository<InventorySlipItem>,
  ledgerRepo: Repository<StockLedger>,
  shopId: string,
): Promise<void> {
  const seedSlips = await slipsRepo.find({
    where: { shopId, locationNote: Like(`${SEED_NOTE}%`) },
  });
  if (seedSlips.length === 0) return;

  const slipIds = seedSlips.map((s) => s.id);
  await ledgerRepo
    .createQueryBuilder()
    .delete()
    .where('slip_id IN (:...slipIds)', { slipIds })
    .execute();
  await itemsRepo
    .createQueryBuilder()
    .delete()
    .where('slip_id IN (:...slipIds)', { slipIds })
    .execute();
  await slipsRepo.remove(seedSlips);
}

async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  // Pre-sync: clear inventory rows so NOT NULL product_id can be added safely
  const bootstrap = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [],
    synchronize: false,
  });
  await bootstrap.initialize();
  await bootstrap.query(`
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'seller_payout_items') THEN
        TRUNCATE TABLE seller_payout_items RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'seller_payouts') THEN
        TRUNCATE TABLE seller_payouts RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'finance_configs') THEN
        TRUNCATE TABLE finance_configs RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'marketing_assets') THEN
        TRUNCATE TABLE marketing_assets RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'marketing_folders') THEN
        TRUNCATE TABLE marketing_folders RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'promotions') THEN
        TRUNCATE TABLE promotions RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'banners') THEN
        TRUNCATE TABLE banners RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'rma_requests') THEN
        TRUNCATE TABLE rma_requests RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'seller_settlements') THEN
        TRUNCATE TABLE seller_settlements RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_status_history') THEN
        TRUNCATE TABLE order_status_history RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_items') THEN
        TRUNCATE TABLE order_items RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'orders') THEN
        TRUNCATE TABLE orders RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'stock_ledger') THEN
        TRUNCATE TABLE stock_ledger RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'inventory_slip_items') THEN
        TRUNCATE TABLE inventory_slip_items RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'inventory_slips') THEN
        TRUNCATE TABLE inventory_slips RESTART IDENTITY CASCADE;
      END IF;
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'inventory_variants') THEN
        TRUNCATE TABLE inventory_variants RESTART IDENTITY CASCADE;
      END IF;
    END $$;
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
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'inventory_variants' AND column_name = 'price'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'inventory_variants' AND column_name = 'selling_price'
      ) THEN
        ALTER TABLE inventory_variants RENAME COLUMN price TO selling_price;
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'inventory_variants' AND column_name = 'unit_price'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'inventory_variants' AND column_name = 'cost_price'
      ) THEN
        ALTER TABLE inventory_variants RENAME COLUMN unit_price TO cost_price;
      END IF;
    END $$;
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'order_items')
         AND NOT EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_name = 'order_items' AND column_name = 'image_snapshot'
         ) THEN
        ALTER TABLE order_items
          ADD COLUMN image_snapshot varchar(2048) NULL;
      END IF;
    END $$;
  `);
  await bootstrap.destroy();

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [
      User,
      Shop,
      Category,
      Product,
      Warehouse,
      WarehouseInventory,
      Variant,
      InventorySlip,
      InventorySlipItem,
      InventoryTransfer,
      InventoryTransferItem,
      StockLedger,
      Order,
      OrderItem,
      OrderStatusHistory,
      SellerSettlement,
      RmaRequest,
AuditLog,
      Backup,
      DsarRequest,
      Promotion,
      Banner,
      MarketingFolder,
      MarketingAsset,
      FinanceConfig,
      SellerPayout,
      SellerPayoutItem,
      Wallet,
      WalletTransaction,
      PayoutRequest,
      MlmClosure,
      MlmRankConfig,
      CommissionLedger,
      MonthlyVolumeSnapshot,
      ProductReview,
      ProductReviewReply,
    ],
    synchronize: process.env.TYPEORM_SYNC === 'true',
  });

  await dataSource.initialize();
  const usersRepo = dataSource.getRepository(User);
  const shopsRepo = dataSource.getRepository(Shop);
  const categoriesRepo = dataSource.getRepository(Category);
  const productsRepo = dataSource.getRepository(Product);
  const warehousesRepo = dataSource.getRepository(Warehouse);
  const variantsRepo = dataSource.getRepository(Variant);
  const slipsRepo = dataSource.getRepository(InventorySlip);
  const slipItemsRepo = dataSource.getRepository(InventorySlipItem);
  const ledgerRepo = dataSource.getRepository(StockLedger);

  console.log('=== 1) Users ===');
  const usersByEmail = new Map<string, User>();
  for (const item of buildSeedUsers()) {
    const user = await upsertUser(usersRepo, item);
    usersByEmail.set(user.email, user);
    console.log(
      `  ${user.email.padEnd(32)} roles=${user.roles.join(',')} status=${user.status}`,
    );
  }

  console.log('\n=== 2) Categories (tree) ===');
  for (const item of CATEGORIES) {
    const cat = await upsertCategory(categoriesRepo, item);
    const indent = item.parentSlug ? '  └ ' : '';
    console.log(
      `  ${indent}${cat.id.padEnd(28)} ${cat.name}${item.parentSlug ? ` ← ${item.parentSlug}` : ''}`,
    );
  }

  const seller = usersByEmail.get('seller@example.com')!;
  const buyerPending = usersByEmail.get('buyer-pending@example.com')!;
  const buyerRejected = usersByEmail.get('buyer-rejected@example.com')!;
  const sellerSuspended = usersByEmail.get('seller-suspended@example.com')!;

  console.log('\n=== 3) Shops ===');
  const approvedShop = await upsertShop(shopsRepo, {
    ownerId: seller.id,
    name: 'Seed Electronics Store',
    taxId: '0101234567',
    countryCode: 'VN',
    documentUrl: PLACEHOLDER_IMG('shop-doc'),
    logoUrl: PLACEHOLDER_IMG('logo'),
    status: ShopStatus.APPROVED,
  });
  console.log(`  APPROVED   ${approvedShop.name} (${approvedShop.id})`);

  // Bind warehouse + CS staff to approved shop
  const warehouseStaff = usersByEmail.get('warehouse@example.com');
  if (warehouseStaff) {
    warehouseStaff.shopId = approvedShop.id;
    await usersRepo.save(warehouseStaff);
    usersByEmail.set(warehouseStaff.email, warehouseStaff);
    console.log(
      `  staff     warehouse@example.com → shopId=${approvedShop.id}`,
    );
  }
  const csStaff = usersByEmail.get('cs@example.com');
  if (csStaff) {
    csStaff.shopId = approvedShop.id;
    await usersRepo.save(csStaff);
    usersByEmail.set(csStaff.email, csStaff);
    console.log(`  staff     cs@example.com → shopId=${approvedShop.id}`);
  }

  const pendingShop = await upsertShop(shopsRepo, {
    ownerId: buyerPending.id,
    name: 'Pending Fashion Shop',
    taxId: '0101234568',
    countryCode: 'VN',
    documentUrl: PLACEHOLDER_IMG('pending-doc'),
    status: ShopStatus.PENDING,
  });
  console.log(`  PENDING    ${pendingShop.name}`);

  const rejectedShop = await upsertShop(shopsRepo, {
    ownerId: buyerRejected.id,
    name: 'Rejected Beauty Shop',
    taxId: '0101234569',
    countryCode: 'VN',
    documentUrl: PLACEHOLDER_IMG('rejected-doc'),
    status: ShopStatus.REJECTED,
    rejectionReason: 'Document unclear — please resubmit',
  });
  console.log(`  REJECTED   ${rejectedShop.name}`);

  const suspendedShop = await upsertShop(shopsRepo, {
    ownerId: sellerSuspended.id,
    name: 'Suspended Toys Shop',
    taxId: '0101234570',
    countryCode: 'VN',
    documentUrl: PLACEHOLDER_IMG('suspended-doc'),
    status: ShopStatus.REJECTED,
    rejectionReason: 'Policy violation',
    violationFlag: true,
    isSuspended: true,
  });
  console.log(`  SUSPENDED  ${suspendedShop.name}`);

  console.log('\n=== 4) Products + variants (approved shop) ===');

  type SeedProduct = {
    title: string;
    description: string;
    categoryId: string;
    images: string[];
    attributes: Record<string, unknown> | null;
    status: ProductStatus;
    rejectionReason?: string | null;
    variants: Array<{
      sku: string;
      sellingPrice: string;
      options?: Record<string, string>;
      images?: string[];
      costPrice: string | null;
      isEnrollmentPackage?: boolean;
    }>;
  };

  const seedProducts: SeedProduct[] = [
    {
      title: 'Wireless Mouse Pro',
      description: 'Ergonomic wireless mouse — ACTIVE',
      categoryId: 'cat-computers-peripherals',
      images: [PLACEHOLDER_IMG('mouse')],
      attributes: { brand: 'MQ' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-MOUSE-001',
          sellingPrice: '29.99',
          options: { color: 'black' },
          costPrice: '18.50',
        },
      ],
    },
    {
      title: 'Mechanical Keyboard',
      description: 'RGB keyboard — ACTIVE out of stock',
      categoryId: 'cat-computers-peripherals',
      images: [PLACEHOLDER_IMG('keyboard')],
      attributes: { switches: 'blue' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-KB-001',
          sellingPrice: '89.00',
          options: { layout: 'ANSI' },
          costPrice: '55.00',
        },
      ],
    },
    {
      title: 'USB-C Hub 7-in-1',
      description: 'Laptop dock — ACTIVE',
      categoryId: 'cat-computers-peripherals',
      images: [PLACEHOLDER_IMG('usb-hub')],
      attributes: { ports: 7 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-HUB-001',
          sellingPrice: '49.90',
          costPrice: '28.00',
        },
      ],
    },
    {
      title: 'Phone Case Clear',
      description: 'Universal clear case — ACTIVE',
      categoryId: 'cat-phones-accessories',
      images: [PLACEHOLDER_IMG('phone-case')],
      attributes: { material: 'TPU' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-CASE-001',
          sellingPrice: '12.00',
          options: { model: 'universal' },
          costPrice: '4.50',
        },
      ],
    },
    {
      title: 'Wireless Earbuds',
      description: 'ANC earbuds — ACTIVE',
      categoryId: 'cat-audio',
      images: [PLACEHOLDER_IMG('earbuds')],
      attributes: { anc: true },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-EAR-001',
          sellingPrice: '59.00',
          costPrice: '32.00',
        },
      ],
    },
    {
      title: 'Cotton T-Shirt',
      description: 'Multi-variant tee — PENDING review',
      categoryId: 'cat-women-fashion',
      images: [PLACEHOLDER_IMG('tshirt')],
      attributes: { material: 'cotton' },
      status: ProductStatus.PENDING,
      variants: [
        {
          sku: 'SEED-TEE-M-BLK',
          sellingPrice: '15.50',
          options: { size: 'M', color: 'black' },
          images: [PLACEHOLDER_IMG('tee-black')],
          costPrice: '8.00',
        },
        {
          sku: 'SEED-TEE-L-RED',
          sellingPrice: '16.50',
          options: { size: 'L', color: 'red' },
          images: [PLACEHOLDER_IMG('tee-red')],
          costPrice: '8.00',
        },
      ],
    },
    {
      title: 'Men Oxford Shirt',
      description: 'Classic oxford — ACTIVE',
      categoryId: 'cat-men-fashion',
      images: [PLACEHOLDER_IMG('oxford')],
      attributes: { material: 'cotton' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-OXFORD-M',
          sellingPrice: '34.00',
          options: { size: 'M', color: 'blue' },
          costPrice: '16.00',
        },
        {
          sku: 'SEED-OXFORD-L',
          sellingPrice: '34.00',
          options: { size: 'L', color: 'blue' },
          costPrice: '16.00',
        },
      ],
    },
    {
      title: 'Running Shoes Lite',
      description: 'Lightweight runners — ACTIVE',
      categoryId: 'cat-footwear',
      images: [PLACEHOLDER_IMG('shoes')],
      attributes: { sport: 'running' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-SHOE-42',
          sellingPrice: '72.00',
          options: { size: '42' },
          costPrice: '38.00',
        },
      ],
    },
    {
      title: 'Face Serum',
      description: 'Rejected listing',
      categoryId: 'cat-skincare',
      images: [PLACEHOLDER_IMG('serum')],
      attributes: null,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Incomplete product description',
      variants: [
        {
          sku: 'SEED-SERUM-001',
          sellingPrice: '24.00',
          costPrice: '12.00',
        },
      ],
    },
    {
      title: 'Hydrating Toner',
      description: 'Daily toner — ACTIVE',
      categoryId: 'cat-skincare',
      images: [PLACEHOLDER_IMG('toner')],
      attributes: { volumeMl: 200 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-TONER-001',
          sellingPrice: '18.50',
          costPrice: '9.00',
        },
      ],
    },
    {
      title: 'Matte Lipstick',
      description: 'Long-wear lip — ACTIVE',
      categoryId: 'cat-makeup',
      images: [PLACEHOLDER_IMG('lipstick')],
      attributes: { finish: 'matte' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-LIP-RED',
          sellingPrice: '14.00',
          options: { shade: 'ruby' },
          costPrice: '5.50',
        },
      ],
    },
    {
      title: 'Building Blocks Set',
      description: 'Hidden by seller',
      categoryId: 'cat-building-toys',
      images: [PLACEHOLDER_IMG('blocks')],
      attributes: { pieces: 200 },
      status: ProductStatus.HIDDEN,
      variants: [
        {
          sku: 'SEED-BLOCKS-001',
          sellingPrice: '39.90',
          costPrice: '20.00',
        },
      ],
    },
    {
      title: 'Bubble Wand Mega',
      description: 'Outdoor bubbles — ACTIVE',
      categoryId: 'cat-outdoor-toys',
      images: [PLACEHOLDER_IMG('bubbles')],
      attributes: null,
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-BUBBLE-001',
          sellingPrice: '9.90',
          costPrice: '3.20',
        },
      ],
    },
    {
      title: 'Desk Lamp',
      description: 'Home living — ACTIVE',
      categoryId: 'cat-lighting',
      images: [PLACEHOLDER_IMG('lamp'), PLACEHOLDER_IMG('lamp-2')],
      attributes: { color: 'white' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-LAMP-001',
          sellingPrice: '45.00',
          costPrice: '22.00',
        },
      ],
    },
    {
      title: 'Folding Chair',
      description: 'Compact furniture — ACTIVE',
      categoryId: 'cat-furniture',
      images: [PLACEHOLDER_IMG('chair')],
      attributes: { foldable: true },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-CHAIR-001',
          sellingPrice: '55.00',
          costPrice: '28.00',
        },
      ],
    },
    {
      title: 'Non-stick Pan 28cm',
      description: 'Kitchen essential — ACTIVE',
      categoryId: 'cat-kitchen',
      images: [PLACEHOLDER_IMG('pan')],
      attributes: { diameterCm: 28 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-PAN-001',
          sellingPrice: '32.00',
          costPrice: '15.00',
        },
      ],
    },
    {
      title: 'Yoga Mat Pro',
      description: 'Non-slip mat — ACTIVE',
      categoryId: 'cat-fitness',
      images: [PLACEHOLDER_IMG('yoga')],
      attributes: { thicknessMm: 6 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-YOGA-001',
          sellingPrice: '28.00',
          options: { color: 'purple' },
          costPrice: '12.00',
        },
      ],
    },
    {
      title: 'Camping Tent 2P',
      description: '2-person dome tent — ACTIVE',
      categoryId: 'cat-camping',
      images: [PLACEHOLDER_IMG('tent')],
      attributes: { persons: 2 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-TENT-001',
          sellingPrice: '120.00',
          costPrice: '65.00',
        },
      ],
    },
    {
      title: 'Mystery Novel Vol.1',
      description: 'Paperback fiction — ACTIVE',
      categoryId: 'cat-fiction',
      images: [PLACEHOLDER_IMG('novel')],
      attributes: { pages: 320, language: 'en' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-BOOK-FIC-001',
          sellingPrice: '11.99',
          costPrice: '4.00',
        },
      ],
    },
    {
      title: 'English Grammar Workbook',
      description: 'Education workbook — ACTIVE',
      categoryId: 'cat-education-books',
      images: [PLACEHOLDER_IMG('workbook')],
      attributes: { level: 'B1' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-BOOK-EDU-001',
          sellingPrice: '16.50',
          costPrice: '6.00',
        },
      ],
    },
    {
      title: 'Potato Chips Classic',
      description: 'Snack pack — ACTIVE',
      categoryId: 'cat-snacks',
      images: [PLACEHOLDER_IMG('chips')],
      attributes: { weightG: 150 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-CHIPS-001',
          sellingPrice: '2.50',
          costPrice: '1.10',
        },
      ],
    },
    {
      title: 'Sparkling Water 6-pack',
      description: 'Beverages multipack — ACTIVE',
      categoryId: 'cat-beverages',
      images: [PLACEHOLDER_IMG('water')],
      attributes: { bottles: 6 },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-WATER-001',
          sellingPrice: '6.90',
          costPrice: '3.40',
        },
      ],
    },
    {
      title: 'Gold Enrollment Package',
      description: 'MLM enrollment SKU',
      categoryId: 'cat-computers-peripherals',
      images: [PLACEHOLDER_IMG('pkg-gold')],
      attributes: { mlm: true },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'PKG-GOLD',
          sellingPrice: '199.00',
          costPrice: '199.00',
          isEnrollmentPackage: true,
        },
      ],
    },
  ];

  const productBySku = new Map<string, Product>();
  for (const item of seedProducts) {
    const product = await upsertProductByTitle(productsRepo, {
      shopId: approvedShop.id,
      title: item.title,
      description: item.description,
      categoryId: item.categoryId,
      images: item.images,
      attributes: item.attributes,
      status: item.status,
      rejectionReason: item.rejectionReason ?? null,
    });

    const variantSummaries: string[] = [];
    for (const v of item.variants) {
      const variant = await upsertVariant(variantsRepo, {
        shopId: approvedShop.id,
        productId: product.id,
        sku: v.sku,
        sellingPrice: v.sellingPrice,
        options: v.options ?? null,
        images: v.images ?? [],
        costPrice: v.costPrice,
        isEnrollmentPackage: v.isEnrollmentPackage ?? false,
      });
      productBySku.set(v.sku, product);
      variantSummaries.push(`${v.sku}`);
    }

    console.log(
      `  ${product.status.padEnd(8)} ${product.title} → ${variantSummaries.join(', ')}`,
    );
  }

  // Keep tee stock under SEED-TEE-001 alias for slip demos — map slips to SEED-TEE-M-BLK
  // Also ensure SEED-TEE-001 exists for backward slip demos
  const teeProduct = [...productBySku.values()].find(
    (p) => p.title === 'Cotton T-Shirt',
  )!;
  await upsertVariant(variantsRepo, {
    shopId: approvedShop.id,
    productId: teeProduct.id,
    sku: 'SEED-TEE-001',
    sellingPrice: '15.50',
    options: { size: 'M', color: 'legacy' },
    images: [],
    costPrice: '8.00',
    isEnrollmentPackage: false,
  });

  console.log('\n=== 5) Inventory — warehouses ===');
  const whHn = await upsertWarehouse(warehousesRepo, {
    shopId: approvedShop.id,
    code: 'KHO-HN',
    address: '12 Nguyễn Trãi, Thanh Xuân, Hà Nội',
  });
  const whHcm = await upsertWarehouse(warehousesRepo, {
    shopId: approvedShop.id,
    code: 'KHO-HCM',
    address: '45 Lê Lợi, Q.1, TP.HCM',
  });
  console.log(`  ${whHn.code.padEnd(10)} ${whHn.address}`);
  console.log(`  ${whHcm.code.padEnd(10)} ${whHcm.address}`);

  console.log('\n=== 6) Inventory — slips + items + ledger ===');
  await resetSeedSlipsAndLedger(
    slipsRepo,
    slipItemsRepo,
    ledgerRepo,
    approvedShop.id,
  );

  const now = new Date();
  type SeedLine = {
    sku: string;
    quantity: number;
    unitCost: string | null;
    quantityBefore?: number;
    quantityAfter?: number;
  };
  const seedSlips: Array<{
    code: string;
    type: InventorySlipType;
    status: InventorySlipStatus;
    warehouseCode: string | null;
    locationNote: string;
    lines: SeedLine[];
  }> = [
    {
      code: 'PN-SEED-001',
      type: InventorySlipType.IN,
      status: InventorySlipStatus.PENDING,
      warehouseCode: 'KHO-HN',
      locationNote: `${SEED_NOTE} pending multi-SKU IN — approve to restock mouse+kb`,
      lines: [
        { sku: 'SEED-MOUSE-001', quantity: 30, unitCost: '18.50' },
        { sku: 'SEED-KB-001', quantity: 10, unitCost: '55.00' },
      ],
    },
    {
      code: 'PN-SEED-002',
      type: InventorySlipType.ADJUST_IN,
      status: InventorySlipStatus.PENDING,
      warehouseCode: 'KHO-HCM',
      locationNote: `${SEED_NOTE} pending ADJUST_IN keyboard`,
      lines: [{ sku: 'SEED-KB-001', quantity: 10, unitCost: '55.00' }],
    },
    {
      code: 'PN-SEED-003',
      type: InventorySlipType.ADJUST_OUT,
      status: InventorySlipStatus.PENDING,
      warehouseCode: 'KHO-HCM',
      locationNote: `${SEED_NOTE} pending ADJUST_OUT overstock — expect INSUFFICIENT_STOCK`,
      lines: [{ sku: 'SEED-KB-001', quantity: 50, unitCost: null }],
    },
    {
      code: 'PN-SEED-004',
      type: InventorySlipType.IN,
      status: InventorySlipStatus.APPROVED,
      warehouseCode: 'KHO-HN',
      locationNote: `${SEED_NOTE} approved multi-SKU IN mouse+tee`,
      lines: [
        {
          sku: 'SEED-MOUSE-001',
          quantity: 100,
          unitCost: '18.50',
          quantityBefore: 0,
          quantityAfter: 100,
        },
        {
          sku: 'SEED-TEE-001',
          quantity: 20,
          unitCost: '8.00',
          quantityBefore: 0,
          quantityAfter: 20,
        },
      ],
    },
    {
      code: 'PN-SEED-005',
      type: InventorySlipType.ADJUST_OUT,
      status: InventorySlipStatus.REJECTED,
      warehouseCode: 'KHO-HN',
      locationNote: `${SEED_NOTE} rejected write-off`,
      lines: [{ sku: 'SEED-MOUSE-001', quantity: 15, unitCost: null }],
    },
  ];

  for (const item of seedSlips) {
    const processed =
      item.status === InventorySlipStatus.PENDING ? null : now;
    const slip = await slipsRepo.save(
      slipsRepo.create({
        shopId: approvedShop.id,
        code: item.code,
        type: item.type,
        status: item.status,
        warehouseCode: item.warehouseCode,
        locationNote: item.locationNote,
        createdByUserId: seller.id,
        processedAt: processed ?? undefined,
      } as any),
    ) as unknown as InventorySlip;

    // Resolve warehouse ID for ledger entries
    const slipWarehouse = item.warehouseCode === 'KHO-HN' ? whHn : whHcm;

    for (const line of item.lines) {
      const slipItem = await slipItemsRepo.save(
        slipItemsRepo.create({
          slipId: slip.id,
          sku: line.sku,
          quantity: line.quantity,
          unitCost: line.unitCost,
        }),
      );

      if (
        item.status === InventorySlipStatus.APPROVED &&
        line.quantityBefore != null &&
        line.quantityAfter != null
      ) {
        await ledgerRepo.save(
          ledgerRepo.create({
            slipId: slip.id,
            slipItemId: slipItem.id,
            shopId: approvedShop.id,
            warehouseId: slipWarehouse.id,
            sku: line.sku,
            type: item.type,
            quantity: line.quantity,
            quantityBefore: line.quantityBefore,
            quantityAfter: line.quantityAfter,
          }),
        );
      }
    }

    console.log(
      `  ${item.status.padEnd(8)} ${item.type.padEnd(11)} ${item.code} (${item.lines.length} lines)`,
    );
  }

  console.log('\n=== 6a) Warehouse Inventories (seed stock into warehouses) ===');
  const whInvRepo = dataSource.getRepository(WarehouseInventory);

  // Seed some stock into warehouses for demo
  const whInvData = [
    { warehouse: whHn, sku: 'SEED-MOUSE-001', available: 60, reserved: 1 },
    { warehouse: whHn, sku: 'SEED-KB-001', available: 25, reserved: 0 },
    { warehouse: whHn, sku: 'SEED-HUB-001', available: 15, reserved: 0 },
    { warehouse: whHcm, sku: 'SEED-MOUSE-001', available: 40, reserved: 2 },
    { warehouse: whHcm, sku: 'SEED-KB-001', available: 10, reserved: 0 },
    { warehouse: whHcm, sku: 'SEED-EAR-001', available: 30, reserved: 0 },
    { warehouse: whHcm, sku: 'SEED-CASE-001', available: 50, reserved: 0 },
    { warehouse: whHn, sku: 'SEED-TONER-001', available: 20, reserved: 0 },
    { warehouse: whHn, sku: 'SEED-LIP-RED', available: 12, reserved: 0 },
    { warehouse: whHcm, sku: 'SEED-YOGA-001', available: 18, reserved: 0 },
    { warehouse: whHcm, sku: 'SEED-LAMP-001', available: 8, reserved: 0 },
    { warehouse: whHn, sku: 'SEED-TENT-001', available: 5, reserved: 0 },
  ];

  for (const item of whInvData) {
    const variant = await variantsRepo.findOne({
      where: { shopId: approvedShop.id, sku: item.sku },
    });
    if (!variant) continue;

    const existing = await whInvRepo.findOne({
      where: { warehouseId: item.warehouse.id, variantId: variant.id },
    });
    if (existing) {
      existing.availableStock = item.available;
      existing.reservedStock = item.reserved;
      await whInvRepo.save(existing);
    } else {
      await whInvRepo.save(
        whInvRepo.create({
          warehouseId: item.warehouse.id,
          variantId: variant.id,
          availableStock: item.available,
          reservedStock: item.reserved,
        }),
      );
    }
  }
  console.log(`  seeded ${whInvData.length} warehouse inventory rows`);

  console.log('\n=== 6b) Inventory Transfers (cross-warehouse) ===');
  const transfersRepo = dataSource.getRepository(InventoryTransfer);
  const transferItemsRepo = dataSource.getRepository(InventoryTransferItem);

  // Transfer 1: RECEIVED (HCM → HN, mouse 10 units)
  const tf1Code = 'TF-SEED-001';
  let tf1 = await transfersRepo.findOne({ where: { code: tf1Code } });
  if (!tf1) {
    tf1 = await transfersRepo.save(
      transfersRepo.create({
        code: tf1Code,
        fromWarehouseId: whHcm.id,
        toWarehouseId: whHn.id,
        status: InventoryTransferStatus.RECEIVED,
        createdByUserId: seller.id,
        approvedByUserId: seller.id,
        receivedByUserId: seller.id,
        shippingNote: `${SEED_NOTE} completed transfer HCM→HN mouse`,
        processedAt: new Date(Date.now() - 3 * 86400_000),
        receivedAt: new Date(Date.now() - 2 * 86400_000),
      }),
    );
    await transferItemsRepo.save(
      transferItemsRepo.create({
        transferId: tf1.id,
        sku: 'SEED-MOUSE-001',
        quantity: 10,
        receivedQuantity: 10,
      }),
    );
    // Ledger entries for completed transfer
    const mouseVariant = await variantsRepo.findOne({
      where: { shopId: approvedShop.id, sku: 'SEED-MOUSE-001' },
    });
    if (mouseVariant) {
      await ledgerRepo.save(
        ledgerRepo.create({
          slipId: tf1.id,
          slipItemId: tf1.id, // reuse for seed simplicity
          shopId: approvedShop.id,
          warehouseId: whHcm.id,
          sku: 'SEED-MOUSE-001',
          type: 'TRANSFER_OUT' as any,
          quantity: 10,
          quantityBefore: 50,
          quantityAfter: 40,
        }),
      );
      await ledgerRepo.save(
        ledgerRepo.create({
          slipId: tf1.id,
          slipItemId: tf1.id,
          shopId: approvedShop.id,
          warehouseId: whHn.id,
          sku: 'SEED-MOUSE-001',
          type: 'TRANSFER_IN' as any,
          quantity: 10,
          quantityBefore: 50,
          quantityAfter: 60,
        }),
      );
    }
  }
  console.log(`  RECEIVED   ${tf1Code} HCM→HN mouse×10`);

  // Transfer 2: IN_TRANSIT (HN → HCM, keyboard 5 units)
  const tf2Code = 'TF-SEED-002';
  let tf2 = await transfersRepo.findOne({ where: { code: tf2Code } });
  if (!tf2) {
    tf2 = await transfersRepo.save(
      transfersRepo.create({
        code: tf2Code,
        fromWarehouseId: whHn.id,
        toWarehouseId: whHcm.id,
        status: InventoryTransferStatus.IN_TRANSIT,
        createdByUserId: seller.id,
        approvedByUserId: seller.id,
        shippingNote: `${SEED_NOTE} in-transit HN→HCM keyboard`,
        processedAt: new Date(Date.now() - 86400_000),
      }),
    );
    await transferItemsRepo.save(
      transferItemsRepo.create({
        transferId: tf2.id,
        sku: 'SEED-KB-001',
        quantity: 5,
        receivedQuantity: 0,
      }),
    );
  }
  console.log(`  IN_TRANSIT ${tf2Code} HN→HCM keyboard×5`);

  // Transfer 3: PENDING (HCM → HN, earbuds 8 units)
  const tf3Code = 'TF-SEED-003';
  let tf3 = await transfersRepo.findOne({ where: { code: tf3Code } });
  if (!tf3) {
    tf3 = await transfersRepo.save(
      transfersRepo.create({
        code: tf3Code,
        fromWarehouseId: whHcm.id,
        toWarehouseId: whHn.id,
        status: InventoryTransferStatus.PENDING,
        createdByUserId: seller.id,
        shippingNote: `${SEED_NOTE} pending transfer HCM→HN earbuds`,
      }),
    );
    await transferItemsRepo.save(
      transferItemsRepo.create({
        transferId: tf3.id,
        sku: 'SEED-EAR-001',
        quantity: 8,
        receivedQuantity: 0,
      }),
    );
  }
  console.log(`  PENDING    ${tf3Code} HCM→HN earbuds×8`);

  // Transfer 4: CANCELLED (HCM → HN, hub)
  const tf4Code = 'TF-SEED-004';
  let tf4 = await transfersRepo.findOne({ where: { code: tf4Code } });
  if (!tf4) {
    tf4 = await transfersRepo.save(
      transfersRepo.create({
        code: tf4Code,
        fromWarehouseId: whHcm.id,
        toWarehouseId: whHn.id,
        status: InventoryTransferStatus.CANCELLED,
        createdByUserId: seller.id,
        shippingNote: `${SEED_NOTE} cancelled transfer`,
      }),
    );
    await transferItemsRepo.save(
      transferItemsRepo.create({
        transferId: tf4.id,
        sku: 'SEED-HUB-001',
        quantity: 3,
        receivedQuantity: 0,
      }),
    );
  }
  console.log(`  CANCELLED  ${tf4Code} HCM→HN hub×3`);

  console.log('\n=== 6) Orders + RMA (buyer@example.com) ===');
  const ordersRepo = dataSource.getRepository(Order);
  const orderItemsRepo = dataSource.getRepository(OrderItem);
  const orderHistoryRepo = dataSource.getRepository(OrderStatusHistory);
  const settlementsRepo = dataSource.getRepository(SellerSettlement);
  const rmaRepo = dataSource.getRepository(RmaRequest);
  const buyer = usersByEmail.get('buyer@example.com')!;
  const mouse = await variantsRepo.findOne({
    where: { shopId: approvedShop.id, sku: 'SEED-MOUSE-001' },
  });
  if (!mouse) {
    throw new Error('SEED-MOUSE-001 variant missing — cannot seed orders');
  }

  const seedAddress = {
    fullName: 'Seed Buyer',
    phone: '0901234567',
    line1: '123 Nguyen Hue',
    city: 'HCM',
    district: 'Q1',
    country: 'VN',
  };

  type SeedOrderSpec = {
    code: string;
    status: OrderStatus;
    paymentMethod: PaymentMethod;
    qty: number;
    note: string;
    paid?: boolean;
    delivered?: boolean;
    withRma?: boolean;
  };

  const seedOrderSpecs: SeedOrderSpec[] = [
    {
      code: 'ORD-SEED-PENDING',
      status: OrderStatus.PENDING,
      paymentMethod: PaymentMethod.COD,
      qty: 1,
      note: `${SEED_NOTE} pending COD — cancel / expiry demos`,
    },
    {
      code: 'ORD-SEED-PAID',
      status: OrderStatus.PAID,
      paymentMethod: PaymentMethod.MOCK,
      qty: 1,
      note: `${SEED_NOTE} paid MOCK — seller confirm → pack`,
      paid: true,
    },
    {
      code: 'ORD-SEED-SHIPPED',
      status: OrderStatus.SHIPPED,
      paymentMethod: PaymentMethod.MOCK,
      qty: 1,
      note: `${SEED_NOTE} shipped — next DELIVERED`,
      paid: true,
    },
    {
      code: 'ORD-SEED-DELIVERED',
      status: OrderStatus.DELIVERED,
      paymentMethod: PaymentMethod.MOCK,
      qty: 1,
      note: `${SEED_NOTE} delivered — RMA window open`,
      paid: true,
      delivered: true,
      withRma: true,
    },
    {
      code: 'ORD-SEED-PAYOUT-PEND',
      status: OrderStatus.DELIVERED,
      paymentMethod: PaymentMethod.MOCK,
      qty: 2,
      note: `${SEED_NOTE} delivered — settlement for PENDING payout`,
      paid: true,
      delivered: true,
    },
    {
      code: 'ORD-SEED-PAYOUT-DONE',
      status: OrderStatus.DELIVERED,
      paymentMethod: PaymentMethod.MOCK,
      qty: 1,
      note: `${SEED_NOTE} delivered — settlement for COMPLETED payout`,
      paid: true,
      delivered: true,
    },
  ];

  for (const spec of seedOrderSpecs) {
    const unit = Number(mouse.sellingPrice);
    const lineTotal = (unit * spec.qty).toFixed(2);
    const shippingFee = '5.00';
    const subtotal = lineTotal;
    const total = (Number(subtotal) + Number(shippingFee)).toFixed(2);

    if (spec.status === OrderStatus.DELIVERED) {
      // Stock adjustments now happen via warehouse_inventories (handled separately in seed)
    } else if (spec.status !== OrderStatus.CANCELLED) {
      // Stock adjustments now happen via warehouse_inventories (handled separately in seed)
    }
    await variantsRepo.save(mouse);

    const order = await ordersRepo.save(
      ordersRepo.create({
        code: spec.code,
        buyerId: buyer.id,
        shopId: approvedShop.id,
        status: spec.status,
        subtotal,
        shippingFee,
        total,
        currency: 'TWD',
        paymentMethod: spec.paymentMethod,
        shippingAddress: seedAddress,
        note: spec.note,
        cancelReason: null,
        paidAt: spec.paid ? new Date() : null,
        deliveredAt: spec.delivered ? new Date() : null,
      }),
    );

    await orderItemsRepo.save(
      orderItemsRepo.create({
        orderId: order.id,
        variantId: mouse.id,
        warehouseId: whHn.id,
        productId: mouse.productId,
        sku: mouse.sku,
        titleSnapshot: 'Seed Wireless Mouse',
        imageSnapshot: firstImage(mouse.images) ?? PLACEHOLDER_IMG('mouse'),
        unitPrice: mouse.sellingPrice,
        quantity: spec.qty,
        lineTotal,
      }),
    );

    const historySteps: Array<{
      from: OrderStatus | null;
      to: OrderStatus;
      note: string;
    }> = [{ from: null, to: OrderStatus.PENDING, note: 'Seed placed' }];
    if (spec.paid) {
      historySteps.push({
        from: OrderStatus.PENDING,
        to: OrderStatus.PAID,
        note: 'Seed MOCK paid',
      });
    }
    if (
      [
        OrderStatus.SHIPPED,
        OrderStatus.DELIVERED,
      ].includes(spec.status)
    ) {
      historySteps.push(
        {
          from: OrderStatus.PAID,
          to: OrderStatus.CONFIRMED,
          note: 'Seed confirmed',
        },
        {
          from: OrderStatus.CONFIRMED,
          to: OrderStatus.PACKED,
          note: 'Seed packed',
        },
        {
          from: OrderStatus.PACKED,
          to: OrderStatus.SHIPPED,
          note: 'Seed shipped',
        },
      );
    }
    if (spec.status === OrderStatus.DELIVERED) {
      historySteps.push({
        from: OrderStatus.SHIPPED,
        to: OrderStatus.DELIVERED,
        note: 'Seed delivered',
      });
    }

    for (const step of historySteps) {
      await orderHistoryRepo.save(
        orderHistoryRepo.create({
          orderId: order.id,
          fromStatus: step.from,
          toStatus: step.to,
          actorId: buyer.id,
          note: step.note,
        }),
      );
    }

    if (spec.delivered) {
      await settlementsRepo.save(
        settlementsRepo.create({
          shopId: approvedShop.id,
          orderId: order.id,
          amount: subtotal,
          currency: 'TWD',
          status: SettlementStatus.PENDING_RECONCILE,
        }),
      );
    }

    if (spec.withRma) {
      await rmaRepo.save(
        rmaRepo.create({
          orderId: order.id,
          buyerId: buyer.id,
          shopId: approvedShop.id,
          status: RmaStatus.PENDING,
          reason: `${SEED_NOTE} sample RMA — defective unit`,
          evidenceUrls: [],
          bankInfo: {
            bankName: 'VCB',
            accountNumber: '0123456789',
            accountName: 'SEED BUYER',
          },
          reviewerId: null,
          reviewNote: null,
          decidedAt: null,
        }),
      );
    }

    console.log(
      `  ${spec.status.padEnd(10)} ${spec.code} qty=${spec.qty}${spec.withRma ? ' +RMA' : ''}`,
    );
  }

  console.log('\n=== 011 Product reviews ===');
  const reviewsRepo = dataSource.getRepository(ProductReview);
  const reviewRepliesRepo = dataSource.getRepository(ProductReviewReply);
  const reviewSeller = usersByEmail.get('seller@example.com')!;

  await reviewsRepo
    .createQueryBuilder()
    .delete()
    .where('comment LIKE :note', { note: `${SEED_NOTE}%` })
    .execute();
  await reviewRepliesRepo
    .createQueryBuilder()
    .delete()
    .where('body LIKE :note', { note: `${SEED_NOTE}%` })
    .execute();
  const oldRevOrders = await ordersRepo
    .createQueryBuilder('o')
    .where('o.code LIKE :code', { code: 'ORD-SEED-REV-%' })
    .getMany();
  if (oldRevOrders.length > 0) {
    const oldIds = oldRevOrders.map((o) => o.id);
    await orderItemsRepo
      .createQueryBuilder()
      .delete()
      .where('order_id IN (:...ids)', { ids: oldIds })
      .execute();
    await ordersRepo
      .createQueryBuilder()
      .delete()
      .where('id IN (:...ids)', { ids: oldIds })
      .execute();
  }

  const reviewSeedSpecs: Array<{
    buyerEmail: string;
    sku: string;
    orderCode: string;
    rating: number;
    comment: string;
    withReply?: boolean;
  }> = [
    {
      buyerEmail: 'buyer@example.com',
      sku: 'SEED-MOUSE-001',
      orderCode: 'ORD-SEED-DELIVERED',
      rating: 5,
      comment: `${SEED_NOTE} Great mouse — seed verified purchase review`,
      withReply: true,
    },
    {
      buyerEmail: 'reviewer-a@example.com',
      sku: 'SEED-HUB-001',
      orderCode: 'ORD-SEED-REV-HUB-A',
      rating: 5,
      comment: `${SEED_NOTE} USB-C hub is rock solid — homepage featured`,
      withReply: true,
    },
    {
      buyerEmail: 'reviewer-b@example.com',
      sku: 'SEED-CASE-001',
      orderCode: 'ORD-SEED-REV-CASE-B',
      rating: 5,
      comment: `${SEED_NOTE} Crystal clear case, fits perfectly`,
    },
    {
      buyerEmail: 'reviewer-c@example.com',
      sku: 'SEED-MOUSE-001',
      orderCode: 'ORD-SEED-REV-MOUSE-C',
      rating: 4,
      comment: `${SEED_NOTE} Comfortable grip, battery lasts days`,
      withReply: true,
    },
    {
      buyerEmail: 'reviewer-d@example.com',
      sku: 'SEED-KB-001',
      orderCode: 'ORD-SEED-REV-KB-D',
      rating: 5,
      comment: `${SEED_NOTE} Clicky blues — love the RGB`,
    },
    {
      buyerEmail: 'reviewer-e@example.com',
      sku: 'SEED-HUB-001',
      orderCode: 'ORD-SEED-REV-HUB-E',
      rating: 4,
      comment: `${SEED_NOTE} Ports work well with my MacBook`,
    },
    {
      buyerEmail: 'reviewer-a@example.com',
      sku: 'SEED-CASE-001',
      orderCode: 'ORD-SEED-REV-CASE-A',
      rating: 5,
      comment: `${SEED_NOTE} Thin and protective — recommend`,
    },
    {
      buyerEmail: 'mlm-f1a@example.com',
      sku: 'SEED-MOUSE-001',
      orderCode: 'ORD-SEED-REV-MOUSE-MLM',
      rating: 5,
      comment: `${SEED_NOTE} Smooth tracking for daily work`,
    },
  ];

  const productReviewCounts = new Map<
    string,
    { sum: number; count: number }
  >();

  for (const spec of reviewSeedSpecs) {
    const reviewBuyer = usersByEmail.get(spec.buyerEmail);
    const variant = await variantsRepo.findOne({
      where: { shopId: approvedShop.id, sku: spec.sku },
    });
    if (!reviewBuyer || !variant) {
      console.log(`  skip ${spec.orderCode} (missing buyer/sku)`);
      continue;
    }

    let order = await ordersRepo.findOne({ where: { code: spec.orderCode } });
    if (!order) {
      const unit = Number(variant.sellingPrice);
      const lineTotal = unit.toFixed(2);
      order = await ordersRepo.save(
        ordersRepo.create({
          code: spec.orderCode,
          buyerId: reviewBuyer.id,
          shopId: approvedShop.id,
          status: OrderStatus.DELIVERED,
          subtotal: lineTotal,
          shippingFee: '5.00',
          total: (unit + 5).toFixed(2),
          currency: 'TWD',
          paymentMethod: PaymentMethod.MOCK,
          shippingAddress: seedAddress,
          note: `${SEED_NOTE} review eligibility order`,
          cancelReason: null,
          paidAt: new Date(),
          deliveredAt: new Date(),
        }),
      );
      await orderItemsRepo.save(
        orderItemsRepo.create({
          orderId: order.id,
          variantId: variant.id,
          warehouseId: whHn.id,
          productId: variant.productId,
          sku: variant.sku,
          titleSnapshot: productBySku.get(spec.sku)?.title ?? spec.sku,
          imageSnapshot:
            firstImage(variant.images) ??
            firstImage(productBySku.get(spec.sku)?.images) ??
            null,
          unitPrice: variant.sellingPrice,
          quantity: 1,
          lineTotal,
        }),
      );
    }

    await reviewsRepo.delete({
      buyerId: reviewBuyer.id,
      productId: variant.productId,
    });
    const seededReview = await reviewsRepo.save(
      reviewsRepo.create({
        productId: variant.productId,
        shopId: approvedShop.id,
        buyerId: reviewBuyer.id,
        orderId: order.id,
        rating: spec.rating,
        comment: spec.comment,
        images: [],
        status: ReviewStatus.VISIBLE,
      }),
    );

    if (spec.withReply) {
      await reviewRepliesRepo.delete({ reviewId: seededReview.id });
      await reviewRepliesRepo.save(
        reviewRepliesRepo.create({
          reviewId: seededReview.id,
          sellerId: reviewSeller.id,
          body: `${SEED_NOTE} Thanks for your feedback!`,
        }),
      );
    }

    const agg = productReviewCounts.get(variant.productId) ?? {
      sum: 0,
      count: 0,
    };
    agg.sum += spec.rating;
    agg.count += 1;
    productReviewCounts.set(variant.productId, agg);

    console.log(
      `  ${spec.rating}★ ${spec.sku.padEnd(16)} ${spec.buyerEmail}${spec.withReply ? ' +reply' : ''}`,
    );
  }

  for (const [productId, agg] of productReviewCounts) {
    await productsRepo.update(
      { id: productId },
      {
        ratingAvg: (agg.sum / agg.count).toFixed(2),
        reviewCount: agg.count,
      },
    );
  }
  console.log(
    `  featured: GET /reviews/featured?minRating=4  (${[...productReviewCounts.values()].reduce((n, a) => n + a.count, 0)} seeded)`,
  );

  console.log('\n=== 008 Compliance demo ===');
  const auditRepo = dataSource.getRepository(AuditLog);
  const dsarRepo = dataSource.getRepository(DsarRequest);
  const backupRepo = dataSource.getRepository(Backup);
  const dsarBuyer = usersByEmail.get('buyer@example.com')!;
  const complianceAdmin = usersByEmail.get(
    (process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com').toLowerCase(),
  )!;
  const complianceSuperAdmin = usersByEmail.get('superadmin@example.com')!;

  await auditRepo
    .createQueryBuilder()
    .delete()
    .where("action LIKE 'admin.platform_staff.%'")
    .orWhere("action LIKE 'admin.dsar.%'")
    .orWhere("action LIKE 'admin.backup.%'")
    .execute();
  await auditRepo.save(
    auditRepo.create({
      level: 'info',
      action: 'admin.platform_staff.create',
      outcome: 'success',
      actorId: complianceAdmin.id,
      actorEmail: complianceAdmin.email,
      actorIp: '127.0.0.1',
      resourceType: 'user',
      resourceId: usersByEmail.get('pending.admin@example.com')?.id ?? null,
      beforeJson: null,
      afterJson: { status: UserStatus.PENDING, pendingRoles: [UserRole.ADMIN] },
      reason: null,
      meta: { seed: true },
    }),
  );

  await dsarRepo
    .createQueryBuilder()
    .delete()
    .where('note LIKE :note', { note: `${SEED_NOTE}%` })
    .execute();
  await dsarRepo.save(
    dsarRepo.create({
      targetUserId: dsarBuyer.id,
      status: DsarRequestStatus.APPROVED,
      createdBy: dsarBuyer.id,
      source: DsarRequestSource.BUYER_SELF,
      approvedBy: complianceAdmin.id,
      executedBy: null,
      note: `${SEED_NOTE} demo DSAR awaiting Super Admin execute`,
    }),
  );

  await backupRepo
    .createQueryBuilder()
    .delete()
    .where('file_name LIKE :name', { name: 'mq-seed-backup%' })
    .execute();
  await backupRepo.save(
    backupRepo.create({
      backupType: BackupType.FULL,
      status: BackupStatus.SUCCESS,
      storageKey: 'backups/seed/mq-seed-backup.zip',
      fileName: 'mq-seed-backup.zip',
      fileSize: '1024',
      checksum: '0'.repeat(64),
      progress: 100,
      postgresVersion: 'seed',
      startedAt: new Date(),
      finishedAt: new Date(),
      createdBy: complianceSuperAdmin.id,
      error: null,
    }),
  );
  console.log('  pending.admin@example.com PENDING platform admin');
  console.log('  DSAR APPROVED for buyer@example.com (await execute)');
  console.log('  sample audit_logs + SUCCESS backup stub');

  // —— 7) Marketing (006) ——
  console.log('\n=== 7) Marketing promotions + banners + media ===');
  const promotionsRepo = dataSource.getRepository(Promotion);
  const bannersRepo = dataSource.getRepository(Banner);
  const foldersRepo = dataSource.getRepository(MarketingFolder);
  const assetsRepo = dataSource.getRepository(MarketingAsset);
  const admin = usersByEmail.get(
    (process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com').toLowerCase(),
  )!;
  const superAdmin = usersByEmail.get('superadmin@example.com')!;
  const accountant = usersByEmail.get('accountant@example.com')!;

  const seedNow = new Date();
  const days = (n: number) =>
    new Date(seedNow.getTime() + n * 24 * 60 * 60 * 1000);

  const promoSeeds: Array<Partial<Promotion> & { name: string }> = [
    {
      shopId: null,
      createdByUserId: admin.id,
      name: `${SEED_NOTE} Platform 10% Summer`,
      type: PromotionType.PERCENT,
      discountValue: '10.00',
      code: null,
      budget: '5000.00',
      startAt: days(-7),
      endAt: days(30),
      scopeType: PromotionScope.PLATFORM,
      skus: [],
      categoryIds: [],
      status: PromotionStatus.ACTIVE,
      rejectionReason: null,
    },
    {
      shopId: null,
      createdByUserId: admin.id,
      name: `${SEED_NOTE} Free Ship Nationwide`,
      type: PromotionType.FREE_SHIP,
      discountValue: '0.00',
      code: null,
      budget: null,
      startAt: days(-3),
      endAt: days(60),
      scopeType: PromotionScope.PLATFORM,
      skus: [],
      categoryIds: [],
      status: PromotionStatus.ACTIVE,
      rejectionReason: null,
    },
    {
      shopId: null,
      createdByUserId: admin.id,
      name: `${SEED_NOTE} Voucher SEED10OFF`,
      type: PromotionType.VOUCHER,
      discountValue: '10.00',
      code: 'SEED10OFF',
      budget: '1000.00',
      startAt: days(-1),
      endAt: days(45),
      scopeType: PromotionScope.PLATFORM,
      skus: [],
      categoryIds: [],
      status: PromotionStatus.ACTIVE,
      rejectionReason: null,
    },
    {
      shopId: null,
      createdByUserId: admin.id,
      name: `${SEED_NOTE} Mouse $5 off`,
      type: PromotionType.FIXED,
      discountValue: '5.00',
      code: null,
      budget: null,
      startAt: days(-2),
      endAt: days(20),
      scopeType: PromotionScope.TARGETED,
      skus: ['SEED-MOUSE-001'],
      categoryIds: [],
      status: PromotionStatus.ACTIVE,
      rejectionReason: null,
    },
    {
      shopId: approvedShop.id,
      createdByUserId: seller.id,
      name: `${SEED_NOTE} Seller audio category 15%`,
      type: PromotionType.PERCENT,
      discountValue: '15.00',
      code: null,
      budget: '500.00',
      startAt: days(1),
      endAt: days(40),
      scopeType: PromotionScope.TARGETED,
      skus: [],
      categoryIds: ['cat-audio'],
      status: PromotionStatus.PENDING,
      rejectionReason: null,
    },
    {
      shopId: approvedShop.id,
      createdByUserId: seller.id,
      name: `${SEED_NOTE} Rejected keyboard flash`,
      type: PromotionType.PERCENT,
      discountValue: '50.00',
      code: null,
      budget: null,
      startAt: days(-10),
      endAt: days(10),
      scopeType: PromotionScope.TARGETED,
      skus: ['SEED-KB-001'],
      categoryIds: [],
      status: PromotionStatus.REJECTED,
      rejectionReason: 'Discount too aggressive for MVP review',
    },
    {
      shopId: null,
      createdByUserId: admin.id,
      name: `${SEED_NOTE} Expired Lunar Sale`,
      type: PromotionType.PERCENT,
      discountValue: '20.00',
      code: null,
      budget: null,
      startAt: days(-60),
      endAt: days(-5),
      scopeType: PromotionScope.PLATFORM,
      skus: [],
      categoryIds: [],
      status: PromotionStatus.EXPIRED,
      rejectionReason: null,
    },
  ];

  for (const p of promoSeeds) {
    const row = await promotionsRepo.save(promotionsRepo.create(p));
    console.log(
      `  promo ${row.status.padEnd(10)} ${row.type.padEnd(10)} ${row.name}`,
    );
  }

  const bannerSeeds: Array<Partial<Banner> & { title: string }> = [
    {
      title: `${SEED_NOTE} Hero VI`,
      imageUrl: PLACEHOLDER_IMG('banner-vi'),
      linkUrl: 'https://example.com/vi/sale',
      lang: BannerLang.VI,
      sortOrder: 0,
      isActive: true,
    },
    {
      title: `${SEED_NOTE} Hero EN`,
      imageUrl: PLACEHOLDER_IMG('banner-en'),
      linkUrl: 'https://example.com/en/sale',
      lang: BannerLang.EN,
      sortOrder: 0,
      isActive: true,
    },
    {
      title: `${SEED_NOTE} Hero TW`,
      imageUrl: PLACEHOLDER_IMG('banner-tw'),
      linkUrl: 'https://example.com/tw/sale',
      lang: BannerLang.TW,
      sortOrder: 0,
      isActive: true,
    },
    {
      title: `${SEED_NOTE} Inactive VI secondary`,
      imageUrl: PLACEHOLDER_IMG('banner-vi-off'),
      linkUrl: null,
      lang: BannerLang.VI,
      sortOrder: 1,
      isActive: false,
    },
  ];

  for (const b of bannerSeeds) {
    const row = await bannersRepo.save(bannersRepo.create(b));
    console.log(
      `  banner ${row.lang} active=${row.isActive} ${row.title}`,
    );
  }

  const folder = await foldersRepo.save(
    foldersRepo.create({
      name: `${SEED_NOTE} Brand Kit 2026`,
      description: 'Seed marketing assets for seller download demos',
    }),
  );
  const assetSpecs = [
    {
      fileName: 'poster-summer.png',
      fileUrl: PLACEHOLDER_IMG('mkt-poster'),
      contentType: 'image/png',
      sizeBytes: 102400,
    },
    {
      fileName: 'guidelines.pdf',
      fileUrl: 'https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf',
      contentType: 'application/pdf',
      sizeBytes: 13264,
    },
  ];
  for (const a of assetSpecs) {
    await assetsRepo.save(
      assetsRepo.create({
        folderId: folder.id,
        ...a,
      }),
    );
  }
  console.log(
    `  folder ${folder.name} (${assetSpecs.length} assets)`,
  );

  // —— 8) Finance (007) ——
  console.log('\n=== 8) Finance configs + payouts ===');
  const financeConfigRepo = dataSource.getRepository(FinanceConfig);
  const payoutsRepo = dataSource.getRepository(SellerPayout);
  const payoutItemsRepo = dataSource.getRepository(SellerPayoutItem);

  const activeConfig = await financeConfigRepo.save(
    financeConfigRepo.create({
      platformFeePercent: '5.0000',
      commissionPercent: '2.0000',
      gatewayName: 'SEED_STUB',
      apiKeyEnc: encryptFinanceSecret('seed-api-key'),
      secretKeyEnc: encryptFinanceSecret('seed-secret-key'),
      status: FinanceConfigStatus.ACTIVE,
      rejectionReason: null,
      createdByUserId: superAdmin.id,
      reviewedByUserId: accountant.id,
      reviewedAt: days(-14),
      activatedAt: days(-14),
    }),
  );
  console.log(
    `  config ACTIVE   fee=${activeConfig.platformFeePercent}% commission=${activeConfig.commissionPercent}%`,
  );

  await financeConfigRepo.save(
    financeConfigRepo.create({
      platformFeePercent: '6.5000',
      commissionPercent: '3.0000',
      gatewayName: 'SEED_STUB_V2',
      apiKeyEnc: encryptFinanceSecret('pending-api-key'),
      secretKeyEnc: encryptFinanceSecret('pending-secret-key'),
      status: FinanceConfigStatus.PENDING_APPROVAL,
      rejectionReason: null,
      createdByUserId: superAdmin.id,
      reviewedByUserId: null,
      reviewedAt: null,
      activatedAt: null,
    }),
  );
  console.log('  config PENDING_APPROVAL (dual-control demo)');

  await financeConfigRepo.save(
    financeConfigRepo.create({
      platformFeePercent: '8.0000',
      commissionPercent: '1.0000',
      gatewayName: 'SEED_REJECTED',
      apiKeyEnc: null,
      secretKeyEnc: null,
      status: FinanceConfigStatus.REJECTED,
      rejectionReason: 'Fee too high for current marketplace mix',
      createdByUserId: superAdmin.id,
      reviewedByUserId: accountant.id,
      reviewedAt: days(-20),
      activatedAt: null,
    }),
  );
  console.log('  config REJECTED');

  const feePct = Number(activeConfig.platformFeePercent);
  const deliveredOrders = await ordersRepo.find({
    where: { shopId: approvedShop.id },
  });
  const byCode = new Map(deliveredOrders.map((o) => [o.code, o]));

  async function attachPayout(opts: {
    orderCode: string;
    settlementStatus: SettlementStatus;
    payoutStatus: PayoutStatus;
    gatewayRef?: string | null;
  }) {
    const order = byCode.get(opts.orderCode);
    if (!order) {
      throw new Error(`Missing order ${opts.orderCode} for finance seed`);
    }
    const settlement = await settlementsRepo.findOne({
      where: { orderId: order.id },
    });
    if (!settlement) {
      throw new Error(`Missing settlement for ${opts.orderCode}`);
    }

    const gross = Number(settlement.amount);
    const shipping = Number(order.shippingFee);
    const platformFee = (gross * feePct) / 100;
    const net = Math.max(0, gross - platformFee - shipping);

    const payout = await payoutsRepo.save(
      payoutsRepo.create({
        shopId: approvedShop.id,
        periodStart: days(-30),
        periodEnd: days(1),
        grossRevenue: gross.toFixed(2),
        platformFee: platformFee.toFixed(2),
        shippingFee: shipping.toFixed(2),
        netAmount: net.toFixed(2),
        currency: 'TWD',
        status: opts.payoutStatus,
        rejectionReason: null,
        createdByUserId: accountant.id,
        approvedByUserId:
          opts.payoutStatus === PayoutStatus.COMPLETED ? admin.id : null,
        completedAt:
          opts.payoutStatus === PayoutStatus.COMPLETED ? days(-1) : null,
        gatewayRef: opts.gatewayRef ?? null,
      }),
    );

    await payoutItemsRepo.save(
      payoutItemsRepo.create({
        payoutId: payout.id,
        settlementId: settlement.id,
        orderId: order.id,
        amount: settlement.amount,
      }),
    );

    settlement.status = opts.settlementStatus;
    await settlementsRepo.save(settlement);

    console.log(
      `  payout ${opts.payoutStatus.padEnd(10)} ${opts.orderCode} net=${payout.netAmount} settlement=${opts.settlementStatus}`,
    );
  }

  await attachPayout({
    orderCode: 'ORD-SEED-PAYOUT-PEND',
    settlementStatus: SettlementStatus.INCLUDED_IN_PAYOUT,
    payoutStatus: PayoutStatus.PENDING,
  });
  await attachPayout({
    orderCode: 'ORD-SEED-PAYOUT-DONE',
    settlementStatus: SettlementStatus.PAID_OUT,
    payoutStatus: PayoutStatus.COMPLETED,
    gatewayRef: 'STUB-SEED-PAYOUT-001',
  });

  const pendingReconcile = await settlementsRepo.count({
    where: {
      shopId: approvedShop.id,
      status: SettlementStatus.PENDING_RECONCILE,
    },
  });
  console.log(
    `  settlements PENDING_RECONCILE remaining=${pendingReconcile} (ORD-SEED-DELIVERED ready for create payout)`,
  );

  console.log('\n=== 9) MLM tree + wallets ===');
  const walletsRepo = dataSource.getRepository(Wallet);
  const closureRepo = dataSource.getRepository(MlmClosure);
  const mlmRoot = usersByEmail.get('mlm-root@example.com')!;
  const mlmF1a = usersByEmail.get('mlm-f1a@example.com')!;
  const mlmF1b = usersByEmail.get('mlm-f1b@example.com')!;
  const mlmF2 = usersByEmail.get('mlm-f2@example.com')!;
  const seedBuyer = usersByEmail.get('buyer@example.com')!;

  mlmRoot.mlmRank = 5;
  mlmRoot.referralCode = 'MLMROOT1';
  mlmRoot.walletPinHash = await hashPassword('123456');
  await usersRepo.save(mlmRoot);

  const attach = async (user: User, referrer: User | null, rank = 1) => {
    user.referrerId = referrer?.id ?? null;
    user.mlmRank = rank;
    if (!user.referralCode) {
      user.referralCode = seedReferralCodeFromEmail(user.email);
    }
    user.walletPinHash = await hashPassword('123456');
    await usersRepo.save(user);
  };

  await attach(mlmF1a, mlmRoot, 3);
  await attach(mlmF1b, mlmRoot, 1);
  await attach(mlmF2, mlmF1a, 1);
  await attach(seedBuyer, mlmRoot, 1);

  await closureRepo.clear();
  const insertClosure = async (userId: string, referrerId: string | null) => {
    await closureRepo.save(
      closureRepo.create({
        ancestorId: userId,
        descendantId: userId,
        depth: 0,
      }),
    );
    if (!referrerId) return;
    const ancestors = await closureRepo.find({
      where: { descendantId: referrerId },
    });
    if (ancestors.length === 0) {
      await closureRepo.save(
        closureRepo.create({
          ancestorId: referrerId,
          descendantId: userId,
          depth: 1,
        }),
      );
      return;
    }
    await closureRepo.save(
      ancestors.map((a) =>
        closureRepo.create({
          ancestorId: a.ancestorId,
          descendantId: userId,
          depth: a.depth + 1,
        }),
      ),
    );
  };

  // Build in order: root → f1 → f2 / buyer
  for (const u of [mlmRoot, mlmF1a, mlmF1b, mlmF2, seedBuyer]) {
    // rebuild self+ancestors; clear rows for this descendant first
    await closureRepo.delete({ descendantId: u.id });
  }
  await insertClosure(mlmRoot.id, null);
  await insertClosure(mlmF1a.id, mlmRoot.id);
  await insertClosure(mlmF1b.id, mlmRoot.id);
  await insertClosure(mlmF2.id, mlmF1a.id);
  await insertClosure(seedBuyer.id, mlmRoot.id);

  for (const u of [mlmRoot, mlmF1a, mlmF1b, mlmF2, seedBuyer]) {
    let wallet = await walletsRepo.findOne({ where: { userId: u.id } });
    if (!wallet) {
      wallet = walletsRepo.create({
        userId: u.id,
        availableBalance: '0.00',
        frozenBalance: '0.00',
        currency: WALLET_CURRENCY_TWD,
      });
    }
    if (u.id === mlmRoot.id) {
      wallet.availableBalance = '500.00';
    } else if (u.id === seedBuyer.id) {
      wallet.availableBalance = '100.00';
    }
    await walletsRepo.save(wallet);
  }
  console.log(
    '  tree: MLMROOT1 → f1a/f1b/buyer; f1a → f2; PIN=123456; root wallet 500',
  );

  console.log('\n=== 10) MLM rank configs ===');
  const ranksRepo = dataSource.getRepository(MlmRankConfig);
  for (const r of DEFAULT_RANK_CONFIGS) {
    const existing = await ranksRepo.findOne({ where: { rank: r.rank } });
    if (existing) {
      existing.name = r.name;
      existing.teamPercent = r.teamPercent;
      existing.referralPercent = r.referralPercent;
      existing.globalFundTier = r.globalFundTier;
      existing.isActive = true;
      await ranksRepo.save(existing);
    } else {
      await ranksRepo.save(
        ranksRepo.create({
          ...r,
          isActive: true,
        }),
      );
    }
  }
  console.log(`  seeded ${DEFAULT_RANK_CONFIGS.length} rank configs`);

  await seedUcaseCommission({
    dataSource,
    hashPassword,
    defaultPassword: resolveDefaultPassword(),
    shopId: approvedShop.id,
    variant: mouse,
    warehouseId: whHn.id,
  });

  console.log('\n=== Credentials ===');
  console.log('Default password:', resolveDefaultPassword());
  console.log(
    'Admin:',
    process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com',
    '/',
    resolveAdminPassword(),
  );
  console.log(`
Flow accounts:
  buyer@example.com              BUYER — no shop (can apply)
  buyer-pending@example.com      BUYER — shop PENDING
  buyer-rejected@example.com     BUYER — shop REJECTED (can resubmit)
  seller@example.com             SELLER — shop APPROVED + products + inventory
  seller-suspended@example.com   SELLER — shop suspended
  locked@example.com             LOCKED account
  pending.admin@example.com      PENDING platform ADMIN (await Super Admin approve)
  admin@example.com              ADMIN review queues (products + inventory slips)
  superadmin@example.com         SUPER_ADMIN — approve staff / DSAR / backups

Compliance (008):
  GET  /admin/platform-staff?status=PENDING
  POST /admin/platform-staff/:id/approve
  GET  /admin/audit-logs?ip=&actorEmail=
  POST /admin/backups  (Idempotency-Key, SUPER_ADMIN)
  POST /users/me/dsar  → POST /admin/dsar/:id/approve → execute
  warehouse@example.com          WAREHOUSE staff (shopId = Seed Electronics Store)
  cs@example.com                 CS (shopId bound for demos)
  accountant@example.com         ACCOUNTANT — finance approve / payouts
  superadmin@example.com         SUPER_ADMIN — submit finance config
  mlm-root@example.com           MLM root rank 5 code MLMROOT1 (wallet PIN 123456)
  mlm-f1a / mlm-f1b / mlm-f2     MLM demo downline (PIN 123456)

Inventory FE quick test (login as seller@example.com):
  POST /products                    → create with variants[] (no images in JSON)
  POST /products/:id/images         → multipart gallery (avatar-style)
  GET  /inventory/warehouses        → KHO-HN, KHO-HCM
  GET  /inventory/variants          → SKUs under products (stock on variant)
  GET  /inventory/slips?status=PENDING
  POST /inventory/slips             → { type, items:[{sku,quantity,unitCost?}], warehouseCode? }
  GET  /products/listing            → stock = SUM(variant.availableStock)

Admin inbox (login as admin@example.com):
  GET  /admin/inventory/slips?status=PENDING
  POST /admin/inventory/slips/:slipId/approve|reject
  GET  /admin/orders?status=PENDING
  GET  /admin/rma?status=PENDING
  GET  /admin/settlements?status=PENDING_RECONCILE
  POST /admin/orders/checkout       → { buyerId, items, shippingAddress, paymentMethod }

Order smoke (buyer@example.com / seller@example.com):
  ORD-SEED-PENDING   PENDING   — cancel / expiry
  ORD-SEED-PAID      PAID      — seller confirm → pack
  ORD-SEED-SHIPPED   SHIPPED   — mark DELIVERED
  ORD-SEED-DELIVERED DELIVERED — sample RMA PENDING + settlement PENDING_RECONCILE
  ORD-SEED-PAYOUT-PEND / DONE  — finance payout demos
  SKU SEED-MOUSE-001 @ Seed Electronics Store
  GET /settlements                  — seller pending reconcile (ORD-SEED-DELIVERED)
  GET /products/:id/reviews         — product reviews
  GET /reviews/featured?minRating=4 — homepage high-rated reviews
  POST /products/:id/reviews        — verified purchase only

Marketing (006) smoke:
  GET  /admin/promotions            — ACTIVE / PENDING / REJECTED / EXPIRED
  GET  /public/banners?lang=VI|EN|TW
  GET  /admin/marketing/folders     — Brand Kit + ZIP download
  Voucher code SEED10OFF

Finance (007) smoke:
  GET  /admin/finance/configs       — ACTIVE + PENDING_APPROVAL + REJECTED
  GET  /admin/payouts               — PENDING + COMPLETED
  POST /admin/payouts               — use ORD-SEED-DELIVERED settlement
  POST /finance/landing-cost
  GET  /finance/transactions

Edge case slip:
  PENDING ADJUST_OUT PN-SEED-003 SEED-KB-001 qty=50 while stock=0 → approve returns 422 INSUFFICIENT_STOCK
`);

  await dataSource.destroy();
  console.log('Done.');
}

seed().catch((error) => {
  console.error('Seed failed:', error);
  process.exitCode = 1;
});
