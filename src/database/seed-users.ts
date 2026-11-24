/**
 * Role accounts (admin, accountant, CS, warehouse, seller, buyer ...). CREATE-ONLY unless SEED_UPDATE_EXISTING=1.
 */
import 'dotenv/config';
import * as argon2 from 'argon2';
import { DataSource } from 'typeorm';
import { UserRole } from '../common/constants/user-role';
import { UserStatus } from '../common/constants/user-status';
import { User } from '../modules/users/entities/user.entity';

interface SeedUser {
  email: string;
  password: string;
  fullName: string;
  roles: UserRole[];
}

function resolveAdminPassword(): string {
  const raw = process.env.SEED_ADMIN_PASSWORD ?? 'Admin123!';
  return raw.replace(/^"|"$/g, '');
}

function resolveDefaultPassword(): string {
  const raw = process.env.SEED_DEFAULT_PASSWORD ?? 'Seed123456!';
  return raw.replace(/^"|"$/g, '');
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
      email: 'seller@example.com',
      password: defaultPassword,
      fullName: 'Seed Seller',
      roles: [UserRole.SELLER],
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
  ];
}

async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
}

async function seed(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required');
  }

  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [User],
    synchronize: process.env.TYPEORM_SYNC === 'true',
  });

  await dataSource.initialize();
  const usersRepository = dataSource.getRepository(User);
  const seedUsers = buildSeedUsers();

  console.log('Seeding role users...');

  for (const item of seedUsers) {
    const email = item.email.toLowerCase();
    const existing = await usersRepository.findOne({ where: { email } });
    // CREATE-ONLY by default: an account that already exists keeps its password, roles and status (a deploy on a database in
    // use must not reset what people have changed). SEED_UPDATE_EXISTING=1 re-applies the seed values (throw-away databases).
    if (existing && process.env.SEED_UPDATE_EXISTING !== '1') {
      console.log(`  exists   ${email.padEnd(28)} left unchanged`);
      continue;
    }
    const passwordHash = await hashPassword(item.password);

    if (existing) {
      existing.passwordHash = passwordHash;
      existing.fullName = item.fullName;
      existing.roles = item.roles;
      existing.status = UserStatus.ACTIVE;
      await usersRepository.save(existing);
      console.log(`  updated  ${email.padEnd(28)} roles=${item.roles.join(',')}`);
      continue;
    }

    await usersRepository.save(
      usersRepository.create({
        email,
        passwordHash,
        fullName: item.fullName,
        avatarUrl: null,
        status: UserStatus.ACTIVE,
        roles: item.roles,
      }),
    );
    console.log(`  created  ${email.padEnd(28)} roles=${item.roles.join(',')}`);
  }

  if (process.env.NODE_ENV === 'production') {
    console.log('\nDone. Passwords are not logged in production.');
  } else {
    console.log('\nDone. Default password (non-admin):', resolveDefaultPassword());
    console.log('Admin:', process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com', '/', resolveAdminPassword());
  }

  await dataSource.destroy();
}

seed().catch(async (error) => {
  console.error('Seed failed:', error);
  process.exitCode = 1;
});
