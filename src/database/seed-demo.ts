import 'dotenv/config';
import * as argon2 from 'argon2';
import { DataSource, Like, Repository } from 'typeorm';
import { InventorySlipStatus } from '../common/constants/inventory-slip-status';
import { InventorySlipType } from '../common/constants/inventory-slip-type';
import { OrderStatus } from '../common/constants/order-status';
import { PaymentMethod } from '../common/constants/payment-method';
import { ProductStatus } from '../common/constants/product-status';
import { RmaStatus } from '../common/constants/rma-status';
import { SettlementStatus } from '../common/constants/settlement-status';
import { ShopStatus } from '../common/constants/shop-status';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import { InventorySlipItem } from '../modules/inventory/entities/inventory-slip-item.entity';
import { InventorySlip } from '../modules/inventory/entities/inventory-slip.entity';
import { StockLedger } from '../modules/inventory/entities/stock-ledger.entity';
import { Variant } from '../modules/inventory/entities/variant.entity';
import { Warehouse } from '../modules/inventory/entities/warehouse.entity';
import { OrderItem } from '../modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from '../modules/orders/entities/order-status-history.entity';
import { Order } from '../modules/orders/entities/order.entity';
import { RmaRequest } from '../modules/orders/entities/rma-request.entity';
import { SellerSettlement } from '../modules/orders/entities/seller-settlement.entity';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { Shop } from '../modules/shops/entities/shop.entity';
import { User } from '../modules/users/entities/user.entity';

/** Marker on seed slips so re-runs replace them cleanly. */
const SEED_NOTE = '[SEED]';

interface SeedUser {
  email: string;
  password: string;
  fullName: string;
  roles: UserRole[];
  status?: UserStatus;
  shopId?: string | null;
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
  ];
}

const CATEGORIES: Array<{
  slug: string;
  name: string;
  nameVi: string;
}> = [
  { slug: 'electronics', name: 'Electronics', nameVi: 'Điện tử' },
  { slug: 'fashion', name: 'Fashion', nameVi: 'Thời trang' },
  { slug: 'home-living', name: 'Home & Living', nameVi: 'Nhà cửa & đời sống' },
  { slug: 'beauty', name: 'Beauty', nameVi: 'Làm đẹp' },
  { slug: 'toys', name: 'Toys', nameVi: 'Đồ chơi' },
];

const PLACEHOLDER_IMG = (label: string) =>
  `https://placehold.co/800x800/png?text=${encodeURIComponent(label)}`;

function firstImage(images: string[] | null | undefined): string | null {
  const url = images?.[0]?.trim();
  return url ? url : null;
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
    if (item.shopId !== undefined) {
      existing.shopId = item.shopId;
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
      shopId: item.shopId ?? null,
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
  item: { slug: string; name: string; nameVi: string },
): Promise<Category> {
  const id = `cat-${item.slug}`;
  const existing = await repo.findOne({ where: { id } });
  if (existing) {
    existing.slug = item.slug;
    existing.name = item.name;
    existing.nameVi = item.nameVi;
    existing.parentId = null;
    return repo.save(existing);
  }
  return repo.save(
    repo.create({
      id,
      slug: item.slug,
      name: item.name,
      nameVi: item.nameVi,
      parentId: null,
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
    availableStock: number;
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
    existing.availableStock = data.availableStock;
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
      availableStock: data.availableStock,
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
      Variant,
      InventorySlip,
      InventorySlipItem,
      StockLedger,
      Order,
      OrderItem,
      OrderStatusHistory,
      SellerSettlement,
      RmaRequest,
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

  console.log('\n=== 2) Categories ===');
  for (const item of CATEGORIES) {
    const cat = await upsertCategory(categoriesRepo, item);
    console.log(`  ${cat.id.padEnd(20)} ${cat.name}`);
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
      availableStock: number;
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
      categoryId: 'cat-electronics',
      images: [PLACEHOLDER_IMG('mouse')],
      attributes: { brand: 'MQ' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-MOUSE-001',
          sellingPrice: '29.99',
          availableStock: 100,
          options: { color: 'black' },
          costPrice: '18.50',
        },
      ],
    },
    {
      title: 'Mechanical Keyboard',
      description: 'RGB keyboard — ACTIVE out of stock',
      categoryId: 'cat-electronics',
      images: [PLACEHOLDER_IMG('keyboard')],
      attributes: { switches: 'blue' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-KB-001',
          sellingPrice: '89.00',
          availableStock: 0,
          options: { layout: 'ANSI' },
          costPrice: '55.00',
        },
      ],
    },
    {
      title: 'Cotton T-Shirt',
      description: 'Multi-variant tee — PENDING review',
      categoryId: 'cat-fashion',
      images: [PLACEHOLDER_IMG('tshirt')],
      attributes: { material: 'cotton' },
      status: ProductStatus.PENDING,
      variants: [
        {
          sku: 'SEED-TEE-M-BLK',
          sellingPrice: '15.50',
          availableStock: 10,
          options: { size: 'M', color: 'black' },
          images: [PLACEHOLDER_IMG('tee-black')],
          costPrice: '8.00',
        },
        {
          sku: 'SEED-TEE-L-RED',
          sellingPrice: '16.50',
          availableStock: 10,
          options: { size: 'L', color: 'red' },
          images: [PLACEHOLDER_IMG('tee-red')],
          costPrice: '8.00',
        },
      ],
    },
    {
      title: 'Face Serum',
      description: 'Rejected listing',
      categoryId: 'cat-beauty',
      images: [PLACEHOLDER_IMG('serum')],
      attributes: null,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Incomplete product description',
      variants: [
        {
          sku: 'SEED-SERUM-001',
          sellingPrice: '24.00',
          availableStock: 0,
          costPrice: '12.00',
        },
      ],
    },
    {
      title: 'Building Blocks Set',
      description: 'Hidden by seller',
      categoryId: 'cat-toys',
      images: [PLACEHOLDER_IMG('blocks')],
      attributes: { pieces: 200 },
      status: ProductStatus.HIDDEN,
      variants: [
        {
          sku: 'SEED-BLOCKS-001',
          sellingPrice: '39.90',
          availableStock: 12,
          costPrice: '20.00',
        },
      ],
    },
    {
      title: 'Desk Lamp',
      description: 'Home living — ACTIVE',
      categoryId: 'cat-home-living',
      images: [PLACEHOLDER_IMG('lamp'), PLACEHOLDER_IMG('lamp-2')],
      attributes: { color: 'white' },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'SEED-LAMP-001',
          sellingPrice: '45.00',
          availableStock: 8,
          costPrice: '22.00',
        },
      ],
    },
    {
      title: 'Gold Enrollment Package',
      description: 'MLM enrollment SKU',
      categoryId: 'cat-electronics',
      images: [PLACEHOLDER_IMG('pkg-gold')],
      attributes: { mlm: true },
      status: ProductStatus.ACTIVE,
      variants: [
        {
          sku: 'PKG-GOLD',
          sellingPrice: '199.00',
          availableStock: 5,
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
        availableStock: v.availableStock,
        options: v.options ?? null,
        images: v.images ?? [],
        costPrice: v.costPrice,
        isEnrollmentPackage: v.isEnrollmentPackage ?? false,
      });
      productBySku.set(v.sku, product);
      variantSummaries.push(`${v.sku}(${v.availableStock})`);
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
    availableStock: 20,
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
      warehouseCode: null,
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
        processedAt: processed,
      }),
    );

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
  ];

  for (const spec of seedOrderSpecs) {
    const unit = Number(mouse.sellingPrice);
    const lineTotal = (unit * spec.qty).toFixed(2);
    const shippingFee = '5.00';
    const subtotal = lineTotal;
    const total = (Number(subtotal) + Number(shippingFee)).toFixed(2);

    if (spec.status === OrderStatus.DELIVERED) {
      mouse.availableStock = Math.max(0, mouse.availableStock - spec.qty);
    } else if (spec.status !== OrderStatus.CANCELLED) {
      mouse.availableStock = Math.max(0, mouse.availableStock - spec.qty);
      mouse.reservedStock += spec.qty;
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
        currency: 'USD',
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
          currency: 'USD',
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
  admin@example.com              ADMIN review queues (products + inventory slips)
  warehouse@example.com          WAREHOUSE staff (shopId = Seed Electronics Store)
  cs@example.com                 CS (shopId bound for demos)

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
  ORD-SEED-DELIVERED DELIVERED — sample RMA PENDING
  SKU SEED-MOUSE-001 @ Seed Electronics Store
  GET /settlements                  — seller pending reconcile (ORD-SEED-DELIVERED)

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
