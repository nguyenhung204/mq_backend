/**
 * Short-email test accounts for a customer test deployment: one account per role and per flow, so a tester can walk
 * through every feature.
 *
 * CREATE-ONLY: a row that already exists (account, wallet, shop, product, variant, stock) is left exactly as it is, so running
 * this on a database where people are already testing never resets a password, a status, a rank, a referrer, a wallet balance,
 * a shop's bank info, a price or a stock level. Set SEED_UPDATE_EXISTING=1 (or pass resetExisting) for the old overwrite
 * behaviour on a throw-away database.
 *
 *   password of every account : TEST_ACCOUNTS_PASSWORD (required, no default)
 *   wallet PIN of every account : 123456
 */
import * as argon2 from 'argon2';
import { DataSource, Repository } from 'typeorm';
import { ProductStatus } from '../../common/constants/product-status';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { WALLET_CURRENCY_PTS, WalletTxDirection, WalletTxReason } from '../../common/constants/wallet.constants';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { Backup } from '../../modules/backups/entities/backup.entity';
import { CommissionLedger } from '../../modules/commission/entities/commission-ledger.entity';
import { CommissionPeriodMark } from '../../modules/commission/entities/commission-period-mark.entity';
import { MonthlyVolumeSnapshot } from '../../modules/commission/entities/monthly-volume-snapshot.entity';
import { FinanceConfig } from '../../modules/finance/entities/finance-config.entity';
import { PlatformFeePeriodMark } from '../../modules/finance/entities/platform-fee-period-mark.entity';
import { SellerPayoutItem } from '../../modules/finance/entities/seller-payout-item.entity';
import { SellerPayout } from '../../modules/finance/entities/seller-payout.entity';
import { FxRate } from '../../modules/fx/entities/fx-rate.entity';
import { InventorySlipItem } from '../../modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from '../../modules/inventory/entities/inventory-slip.entity';
import { InventoryTransferItem } from '../../modules/inventory/entities/inventory-transfer-item.entity';
import { InventoryTransfer } from '../../modules/inventory/entities/inventory-transfer.entity';
import { StockLedger } from '../../modules/inventory/entities/stock-ledger.entity';
import { Variant } from '../../modules/inventory/entities/variant.entity';
import { Warehouse } from '../../modules/inventory/entities/warehouse.entity';
import { WarehouseInventory } from '../../modules/inventory/entities/warehouse-inventory.entity';
import { Banner } from '../../modules/marketing/entities/banner.entity';
import { MarketingAsset } from '../../modules/marketing/entities/marketing-asset.entity';
import { MarketingFolder } from '../../modules/marketing/entities/marketing-folder.entity';
import { Promotion } from '../../modules/marketing/entities/promotion.entity';
import { MlmClosure } from '../../modules/mlm/entities/mlm-closure.entity';
import { MlmRankConfig } from '../../modules/mlm/entities/mlm-rank-config.entity';
import { OrderItem } from '../../modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from '../../modules/orders/entities/order-status-history.entity';
import { Order } from '../../modules/orders/entities/order.entity';
import { OrderProofFile } from '../../modules/orders/entities/order-proof-file.entity';
import { RmaRequest } from '../../modules/orders/entities/rma-request.entity';
import { SellerSettlement } from '../../modules/orders/entities/seller-settlement.entity';
import { Category } from '../../modules/products/entities/category.entity';
import { Product } from '../../modules/products/entities/product.entity';
import { ProductReview } from '../../modules/reviews/entities/product-review.entity';
import { ProductReviewReply } from '../../modules/reviews/entities/product-review-reply.entity';
import { Shop } from '../../modules/shops/entities/shop.entity';
import { DsarRequest } from '../../modules/users/entities/dsar-request.entity';
import { User } from '../../modules/users/entities/user.entity';
import { PayoutRequest } from '../../modules/wallet/entities/payout-request.entity';
import { WalletTransaction } from '../../modules/wallet/entities/wallet-transaction.entity';
import { Wallet } from '../../modules/wallet/entities/wallet.entity';

const DOMAIN = '@mq.com';
/** Every account this seed creates (seeding/test-accounts-admin.ts checks, re-passwords and locks exactly these). */
export const TEST_ACCOUNT_EMAILS = [
  'sa', 'ad', 'ke', 'cs', 'kho', 'ban', 'cs1', 'kho1', 'ke1', 'moi', 'khoa', 'a', 'b', 'c', 'd', 'mua',
].map((local) => `${local}${DOMAIN}`);
/** UI-17: points the seed puts in a wallet, each with its ledger row */
export const SEED_OPENING_POINTS: Record<string, string> = {
  [`a${DOMAIN}`]: '1000.00', [`b${DOMAIN}`]: '500.00', [`c${DOMAIN}`]: '200.00', [`mua${DOMAIN}`]: '500.00',
};
export const SEED_OPENING_REF = 'seed_opening';
const PIN = '123456';
const img = (n: number) => `/images/products/${String(n).padStart(2, '0')}.jpg`;

const hash = (plain: string) =>
  argon2.hash(plain, { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });

function referralCode(email: string): string {
  const local = email.split('@')[0].replace(/[^a-z0-9]/gi, '').toUpperCase();
  return `T${local}`.padEnd(8, '0').slice(0, 8);
}

async function ensureUser(
  repo: Repository<User>,
  passwordHash: string,
  pinHash: string,
  reset: boolean,
  created: Set<string>,
  item: {
    local: string;
    fullName: string;
    roles: UserRole[];
    status?: UserStatus;
    shopId?: string | null;
    referrerId?: string | null;
    rank?: number;
  },
): Promise<User> {
  const email = `${item.local}${DOMAIN}`;
  const existing = await repo.findOne({ where: { email } });
  // create-only: an account that already exists is never touched (password, status, rank, referrer, PIN stay as they are)
  if (existing && !reset) return existing;
  const fields = {
    passwordHash,
    fullName: item.fullName,
    roles: item.roles,
    status: item.status ?? UserStatus.ACTIVE,
    shopId: item.shopId ?? null,
    walletPinHash: pinHash,
    pendingRoles: null,
    ...(item.referrerId !== undefined ? { referrerId: item.referrerId } : {}),
    ...(item.rank !== undefined ? { mlmRank: item.rank } : {}),
  };
  if (existing) {
    Object.assign(existing, fields);
    if (!existing.referralCode) existing.referralCode = referralCode(email);
    return repo.save(existing);
  }
  const saved = await repo.save(
    repo.create({
      email,
      avatarUrl: null,
      referrerId: null,
      referralCode: referralCode(email),
      mlmRank: 0, // UI-18: rank 1 is earned by opening a shop; only the accounts below that need a rank get one
      consecutiveQualifyingMonths: 0,
      referralRateOverride: null,
      ...fields,
    }),
  );
  created.add(saved.id);
  return saved;
}

async function ensureWallet(repo: Repository<Wallet>, userId: string, balance: string, reset: boolean): Promise<void> {
  let w = await repo.findOne({ where: { userId } });
  if (w && !reset) return; // never overwrite a balance that already exists
  if (!w) w = repo.create({ userId, availableBalance: '0.00', frozenBalance: '0.00', currency: WALLET_CURRENCY_PTS });
  const delta = Number(balance) - Number(w.availableBalance);
  w.availableBalance = balance;
  w.currency = WALLET_CURRENCY_PTS;
  // UI-17: a balance always has the ledger row that explains it
  await repo.manager.transaction(async (em) => {
    const saved = await em.getRepository(Wallet).save(w);
    if (delta === 0) return;
    await em.getRepository(WalletTransaction).save({
      walletId: saved.id,
      userId,
      direction: delta > 0 ? WalletTxDirection.IN : WalletTxDirection.OUT,
      reason: WalletTxReason.ADJUST,
      amount: Math.abs(delta).toFixed(2),
      availableAfter: balance,
      frozenAfter: saved.frozenBalance,
      refType: SEED_OPENING_REF,
      meta: { note: 'Test data: opening points' },
    });
  });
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

async function upsertCategory(repo: Repository<Category>, slug: string, name: string, nameVi: string, nameTw: string, parentSlug?: string) {
  const id = `cat-${slug}`;
  const parentId = parentSlug ? `cat-${parentSlug}` : null;
  const existing = await repo.findOne({ where: { id } });
  if (existing) return existing;
  return repo.save(repo.create({ id, slug, name, nameVi, nameTw, parentId }));
}

export const TEST_ACCOUNTS_ENTITIES = [
    User, Shop, Category, Product, Warehouse, WarehouseInventory, Variant,
    InventorySlip, InventorySlipItem, InventoryTransfer, InventoryTransferItem, StockLedger,
    Order, OrderProofFile, OrderItem, OrderStatusHistory, SellerSettlement, RmaRequest,
    AuditLog, Backup, DsarRequest, Promotion, Banner, MarketingFolder, MarketingAsset,
    FinanceConfig, SellerPayout, SellerPayoutItem, FxRate, PlatformFeePeriodMark,
    Wallet, WalletTransaction, PayoutRequest, MlmClosure, MlmRankConfig,
    CommissionLedger, CommissionPeriodMark, MonthlyVolumeSnapshot,
    ProductReview, ProductReviewReply,
];

export interface SeedTestAccountsOptions {
  /** password of every account (>= 8 characters) */
  password: string;
  /** overwrite rows that already exist (throw-away databases only). Default: create-only. */
  resetExisting?: boolean;
}

export async function seedTestAccounts(ds: DataSource, opts: SeedTestAccountsOptions): Promise<void> {
  const password = opts.password;
  if (password.length < 8) throw new Error('TEST_ACCOUNTS_PASSWORD must have at least 8 characters');
  const reset = opts.resetExisting === true;
  const created = new Set<string>(); // ids of the accounts created by THIS run (only these get a referral closure)

  const users = ds.getRepository(User);
  const shops = ds.getRepository(Shop);
  const wallets = ds.getRepository(Wallet);
  const closure = ds.getRepository(MlmClosure);
  const passwordHash = await hash(password);
  const pinHash = await hash(PIN);
  const mk = (local: string, fullName: string, roles: UserRole[], extra: Partial<Parameters<typeof ensureUser>[5]> = {}) =>
    ensureUser(users, passwordHash, pinHash, reset, created, { local, fullName, roles, ...extra });

  console.log('Seeding short-email test accounts...');

  // ---- platform staff (no shop): see the whole platform --------------------------------------------------------
  const sa = await mk('sa', 'Test Super Admin', [UserRole.SUPER_ADMIN]);
  const ad = await mk('ad', 'Test Admin', [UserRole.ADMIN]);
  const ke = await mk('ke', 'Test Ke toan (nen tang)', [UserRole.ACCOUNTANT]);
  const cs = await mk('cs', 'Test CSKH (nen tang)', [UserRole.CS]);
  const kho = await mk('kho', 'Test Kho (nen tang)', [UserRole.WAREHOUSE]);

  // ---- seller with an approved shop, a warehouse and stocked products ------------------------------------------
  const ban = await mk('ban', 'Test Nguoi ban', [UserRole.BUYER, UserRole.SELLER], { rank: 1 });
  let shop = await shops.findOne({ where: { ownerId: ban.id } });
  const shopFields = {
    name: 'Cua hang Test',
    taxId: '0109999001',
    countryCode: 'VN',
    documentUrl: img(1),
    logoUrl: img(2),
    bannerUrl: null,
    status: ShopStatus.APPROVED,
    rejectionReason: null,
    violationFlag: false,
    isSuspended: false,
    bankInfo: { bankName: 'Vietcombank', accountNumber: '0019990001234', accountName: 'CUA HANG TEST', qrUrl: null as string | null },
  };
  if (!shop) shop = await shops.save(shops.create({ ownerId: ban.id, ...shopFields }));
  else if (reset) shop = await shops.save(Object.assign(shop, shopFields));

  // shop staff: bound to this shop (they only act on this shop)
  await mk('cs1', 'Test CSKH shop', [UserRole.CS], { shopId: shop.id });
  await mk('kho1', 'Test Kho shop', [UserRole.WAREHOUSE], { shopId: shop.id });
  await mk('ke1', 'Test Ke toan shop', [UserRole.ACCOUNTANT], { shopId: shop.id });

  // ---- buyers ----------------------------------------------------------------------------------------------------
  const moi = await mk('moi', 'Test Nguoi moi (xin mo shop)', [UserRole.BUYER]); // no shop: applies for one, admin approves
  await mk('khoa', 'Test Tai khoan bi khoa', [UserRole.BUYER], { status: UserStatus.LOCKED });

  // ---- referral tree with ranks and wallets (a -> b -> c, d ; a -> mua) ----------------------------------------
  // a..d hold a rank without a shop on purpose (as if a Super Admin had set it by hand): they exist to test TEAM / GLOBAL
  const a = await mk('a', 'Test MLM goc (rank 5)', [UserRole.BUYER], { rank: 5, referrerId: null });
  const b = await mk('b', 'Test MLM F1 (rank 3)', [UserRole.BUYER], { rank: 3, referrerId: a.id });
  const c = await mk('c', 'Test MLM F2 c (rank 1)', [UserRole.BUYER], { rank: 1, referrerId: b.id });
  const d = await mk('d', 'Test MLM F2 d (rank 1)', [UserRole.BUYER], { rank: 1, referrerId: b.id });
  const mua = await mk('mua', 'Test Nguoi mua', [UserRole.BUYER], { rank: 0, referrerId: a.id });
  const tree: Array<[User, User | null]> = [[a, null], [b, a], [c, b], [d, b], [mua, a]];
  for (const [u, ref] of tree) {
    if (created.has(u.id) || reset) await buildClosure(closure, u.id, ref?.id ?? null);
    await ensureWallet(wallets, u.id, SEED_OPENING_POINTS[u.email] ?? '0.00', reset);
  }
  for (const u of [sa, ad, ke, cs, kho, ban, moi]) await ensureWallet(wallets, u.id, '0.00', reset);

  // ---- catalog of the test shop (stocked, TWD; some over 2000 TWD so the referral commission applies) -----------
  const cats = ds.getRepository(Category);
  await upsertCategory(cats, 'electronics', 'Electronics', 'Điện tử', '電子產品');
  await upsertCategory(cats, 'computers-peripherals', 'Computers & Peripherals', 'Máy tính & linh kiện', '電腦與周邊', 'electronics');
  await upsertCategory(cats, 'audio', 'Audio', 'Âm thanh', '音響設備', 'electronics');
  await upsertCategory(cats, 'fashion', 'Fashion', 'Thời trang', '時尚');
  await upsertCategory(cats, 'men-fashion', 'Men', 'Nam', '男裝', 'fashion');
  await upsertCategory(cats, 'home-living', 'Home & Living', 'Nhà cửa & đời sống', '居家生活');
  await upsertCategory(cats, 'kitchen', 'Kitchen', 'Nhà bếp', '廚房用品', 'home-living');

  const products = ds.getRepository(Product);
  const variants = ds.getRepository(Variant);
  const warehouses = ds.getRepository(Warehouse);
  const whInv = ds.getRepository(WarehouseInventory);
  let wh = await warehouses.findOne({ where: { shopId: shop.id, code: 'KHO-TEST' } });
  if (!wh) wh = await warehouses.save(warehouses.create({ shopId: shop.id, code: 'KHO-TEST', address: '1 Duong Test, Quan 1, TP.HCM' }));

  type Item = { title: string; desc: string; cat: string; image: number; variants: Array<{ sku: string; price: string; options?: Record<string, string>; stock: number }> };
  const catalog: Item[] = [
    { title: 'Laptop Test 14 inch', desc: 'Laptop mỏng nhẹ, RAM 16GB, SSD 512GB', cat: 'cat-computers-peripherals', image: 3, variants: [{ sku: 'T-LAPTOP-14', price: '18900.00', stock: 20 }] },
    { title: 'Tai nghe Test chống ồn', desc: 'Bluetooth, chống ồn chủ động, pin 28 giờ', cat: 'cat-audio', image: 4, variants: [{ sku: 'T-EAR-ANC', price: '2490.00', stock: 50 }] },
    { title: 'Chuột không dây Test', desc: 'Chuột 2.4GHz yên tĩnh', cat: 'cat-computers-peripherals', image: 5, variants: [{ sku: 'T-MOUSE', price: '390.00', stock: 100 }] },
    { title: 'Bàn phím cơ Test', desc: 'Layout TKL, switch xanh', cat: 'cat-computers-peripherals', image: 6, variants: [{ sku: 'T-KB-TKL', price: '2100.00', stock: 30 }] },
    { title: 'Áo thun Test', desc: 'Áo thun cotton unisex', cat: 'cat-men-fashion', image: 7, variants: [
      { sku: 'T-TEE-M', price: '450.00', options: { size: 'M' }, stock: 80 },
      { sku: 'T-TEE-L', price: '450.00', options: { size: 'L' }, stock: 80 },
    ] },
    { title: 'Nồi chiên không dầu Test', desc: 'Dung tích 5 lít', cat: 'cat-kitchen', image: 8, variants: [{ sku: 'T-AIRFRY-5L', price: '3200.00', stock: 15 }] },
  ];
  for (const it of catalog) {
    let p = await products.findOne({ where: { shopId: shop.id, title: it.title } });
    const pf = { shopId: shop.id, title: it.title, description: it.desc, categoryId: it.cat, images: [img(it.image)], attributes: null, status: ProductStatus.ACTIVE, rejectionReason: null };
    if (!p) p = await products.save(products.create(pf));
    else if (reset) p = await products.save(Object.assign(p, pf));
    for (const v of it.variants) {
      let variant = await variants.findOne({ where: { shopId: shop.id, sku: v.sku } });
      const vf = { shopId: shop.id, productId: p.id, sku: v.sku, sellingPrice: v.price, options: v.options ?? null, images: [], isEnrollmentPackage: false };
      if (!variant) variant = await variants.save(variants.create(vf));
      else if (reset) variant = await variants.save(Object.assign(variant, vf));
      const inv = await whInv.findOne({ where: { warehouseId: wh.id, variantId: variant.id } });
      if (inv) { if (reset) { inv.availableStock = v.stock; inv.reservedStock = 0; await whInv.save(inv); } } // never reset live stock / reservations
      else await whInv.save(whInv.create({ warehouseId: wh.id, variantId: variant.id, availableStock: v.stock, reservedStock: 0 }));
    }
  }

  console.log(`  ${shop.name}: ${catalog.length} products, warehouse ${wh.code}`);
  console.log('Done. Accounts (password TEST_ACCOUNTS_PASSWORD, wallet PIN 123456):');
  for (const u of [sa, ad, ke, cs, kho, ban, moi, a, b, c, d, mua]) console.log(`  ${u.email.padEnd(14)} ${u.roles.join(',')}`);
  console.log('  cs1@mq.com kho1@mq.com ke1@mq.com (staff bound to the test shop), khoa@mq.com (locked)');
}
