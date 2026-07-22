import 'dotenv/config';
import * as argon2 from 'argon2';
import { DataSource, Repository } from 'typeorm';
import { ProductStatus } from '../common/constants/product-status';
import { ShopStatus } from '../common/constants/shop-status';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import { Category } from '../modules/products/entities/category.entity';
import { Product } from '../modules/products/entities/product.entity';
import { Shop } from '../modules/shops/entities/shop.entity';
import { User } from '../modules/users/entities/user.entity';

interface SeedUser {
  email: string;
  password: string;
  fullName: string;
  roles: UserRole[];
  status?: UserStatus;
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

async function upsertProductBySku(
  repo: Repository<Product>,
  data: {
    shopId: string;
    title: string;
    description: string;
    categoryId: string;
    price: string;
    stock: number;
    sku: string;
    images: string[];
    attributes: Record<string, unknown> | null;
    status: ProductStatus;
    rejectionReason?: string | null;
  },
): Promise<Product> {
  const existing = await repo.findOne({
    where: { shopId: data.shopId, sku: data.sku },
  });
  if (existing) {
    Object.assign(existing, {
      title: data.title,
      description: data.description,
      categoryId: data.categoryId,
      price: data.price,
      stock: data.stock,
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
      price: data.price,
      stock: data.stock,
      sku: data.sku,
      images: data.images,
      attributes: data.attributes,
      status: data.status,
      rejectionReason: data.rejectionReason ?? null,
    }),
  );
}

async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [User, Shop, Category, Product],
    synchronize: process.env.TYPEORM_SYNC === 'true',
  });

  await dataSource.initialize();
  const usersRepo = dataSource.getRepository(User);
  const shopsRepo = dataSource.getRepository(Shop);
  const categoriesRepo = dataSource.getRepository(Category);
  const productsRepo = dataSource.getRepository(Product);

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

  console.log('\n=== 4) Products (approved shop) ===');
  const products: Array<{
    title: string;
    description: string;
    categoryId: string;
    price: string;
    stock: number;
    sku: string;
    images: string[];
    attributes: Record<string, unknown> | null;
    status: ProductStatus;
    rejectionReason?: string | null;
  }> = [
    {
      title: 'Wireless Mouse Pro',
      description: 'Ergonomic wireless mouse — seed ACTIVE in stock',
      categoryId: 'cat-electronics',
      price: '29.99',
      stock: 50,
      sku: 'SEED-MOUSE-001',
      images: [PLACEHOLDER_IMG('mouse')],
      attributes: { color: 'black', wireless: true },
      status: ProductStatus.ACTIVE,
    },
    {
      title: 'Mechanical Keyboard',
      description: 'RGB keyboard — seed ACTIVE out of stock (watermark)',
      categoryId: 'cat-electronics',
      price: '89.00',
      stock: 0,
      sku: 'SEED-KB-001',
      images: [PLACEHOLDER_IMG('keyboard')],
      attributes: { switches: 'blue' },
      status: ProductStatus.ACTIVE,
    },
    {
      title: 'Cotton T-Shirt',
      description: 'Awaiting admin review — seed PENDING',
      categoryId: 'cat-fashion',
      price: '15.50',
      stock: 100,
      sku: 'SEED-TEE-001',
      images: [PLACEHOLDER_IMG('tshirt')],
      attributes: { size: 'M' },
      status: ProductStatus.PENDING,
    },
    {
      title: 'Face Serum',
      description: 'Rejected listing — seed REJECTED',
      categoryId: 'cat-beauty',
      price: '24.00',
      stock: 20,
      sku: 'SEED-SERUM-001',
      images: [PLACEHOLDER_IMG('serum')],
      attributes: null,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Incomplete product description',
    },
    {
      title: 'Building Blocks Set',
      description: 'Hidden by seller — seed HIDDEN',
      categoryId: 'cat-toys',
      price: '39.90',
      stock: 12,
      sku: 'SEED-BLOCKS-001',
      images: [PLACEHOLDER_IMG('blocks')],
      attributes: { pieces: 200 },
      status: ProductStatus.HIDDEN,
    },
    {
      title: 'Desk Lamp',
      description: 'Home living — seed ACTIVE for listing filter',
      categoryId: 'cat-home-living',
      price: '45.00',
      stock: 8,
      sku: 'SEED-LAMP-001',
      images: [PLACEHOLDER_IMG('lamp'), PLACEHOLDER_IMG('lamp-2')],
      attributes: { color: 'white' },
      status: ProductStatus.ACTIVE,
    },
  ];

  for (const item of products) {
    const product = await upsertProductBySku(productsRepo, {
      shopId: approvedShop.id,
      title: item.title,
      description: item.description,
      categoryId: item.categoryId,
      price: item.price,
      stock: item.stock,
      sku: item.sku,
      images: item.images,
      attributes: item.attributes,
      status: item.status,
      rejectionReason: item.rejectionReason ?? null,
    });
    console.log(
      `  ${product.status.padEnd(8)} ${(product.sku ?? '').padEnd(18)} stock=${product.stock} — ${product.title}`,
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
  seller@example.com             SELLER — shop APPROVED + products
  seller-suspended@example.com   SELLER — shop suspended
  locked@example.com             LOCKED account
  admin@example.com              ADMIN review queues
`);

  await dataSource.destroy();
  console.log('Done.');
}

seed().catch((error) => {
  console.error('Seed failed:', error);
  process.exitCode = 1;
});
