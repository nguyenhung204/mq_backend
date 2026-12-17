import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { ProductStatus } from '../../../common/constants/product-status';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { seedTestAccounts, TEST_ACCOUNTS_ENTITIES } from '../../../database/seeding/test-accounts';
import { Product } from '../entities/product.entity';
import { ListingSort, ProductsRepository } from './products.repository';

/** UI-19: a price sort orders the whole catalogue, not the 8 products of one page. */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('listPublic price sort (real Postgres)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  let repo: ProductsRepository;

  beforeAll(async () => {
    ds = await openScratchDb('t_listing_sort', { entities: TEST_ACCOUNTS_ENTITIES, synchronize: true });
    await seedTestAccounts(ds, { password: 'test-password-1' }); // one approved shop, 6 products
    repo = new ProductsRepository(ds.getRepository(Product));
    const [shop] = await ds.query(`SELECT id FROM shops LIMIT 1`);
    // 20 more products, all made at the same instant; prices repeat (n mod 7), each with a dearer second variant
    await ds.query(
      `WITH p AS (
         INSERT INTO products (shop_id, title, description, category_id, images, status, created_at)
         SELECT $1, 'S' || n, 'd', 'cat-audio', '[]', $2, '2026-01-01' FROM generate_series(1, 20) n RETURNING id, title
       )
       INSERT INTO inventory_variants (shop_id, product_id, sku, selling_price, images)
       SELECT $1, p.id, p.title || '-' || k, (substr(p.title, 2)::int % 7) * 100 + 10 + k * 5000, '[]' FROM p, generate_series(0, 1) k`,
      [shop.id, ProductStatus.ACTIVE],
    );
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_listing_sort');
  });

  const walk = async (sort?: ListingSort) => {
    const ids: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const r = await repo.listPublic({ page, pageSize: 8, sort });
      expect(r.total).toBe(26);
      ids.push(...r.items.map((p) => p.id));
    }
    expect(new Set(ids).size).toBe(26); // no product twice, none missing
    const prices = await repo.priceRangeByProductIds(ids);
    return ids.map((id) => prices.get(id)!.minPrice);
  };

  it('low to high and high to low hold across every page', async () => {
    const low = await walk('price-low');
    expect(low).toEqual([...low].sort((a, b) => a - b));
    expect(low[0]).toBe(10);
    const high = await walk('price-high');
    expect(high).toEqual([...high].sort((a, b) => b - a));
    expect(high[0]).toBe(18900);
  });

  it('without a sort: newest first as before, every product once even when the dates are equal', async () => {
    await walk();
    const first = await repo.listPublic({ page: 1, pageSize: 6 });
    expect(first.items.every((p) => !/^S\d+$/.test(p.title))).toBe(true); // the seeded ones are the newest
  });

  it('keeps the filters', async () => {
    const r = await repo.listPublic({ page: 1, pageSize: 8, sort: 'price-low', minPrice: 2000, maxPrice: 3500, categoryId: 'cat-audio' });
    expect(r.items.map((p) => p.title)).toEqual(['Tai nghe Test chống ồn']);
  });
});
