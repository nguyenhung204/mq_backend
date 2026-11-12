import { InventoryTransferRepository } from './inventory-transfer.repository';

describe('InventoryTransferRepository.list shop filter (A4)', () => {
  const qb = {
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    skip: jest.fn().mockReturnThis(),
    take: jest.fn().mockReturnThis(),
    getManyAndCount: jest.fn().mockResolvedValue([[], 0]),
  };
  const repo = new InventoryTransferRepository(
    { createQueryBuilder: jest.fn(() => qb) } as never,
    {} as never,
  );

  beforeEach(() => jest.clearAllMocks());

  it('adds a parameterised "warehouse of this shop on either side" clause', async () => {
    await repo.list({ page: 1, pageSize: 20, shopId: 'shop-1', status: undefined });
    const call = qb.andWhere.mock.calls.find(([sql]) =>
      String(sql).includes('warehouses'),
    );
    expect(call).toBeDefined();
    const sql = String(call![0]);
    expect(sql).toContain('t.from_warehouse_id IN');
    expect(sql).toContain('t.to_warehouse_id IN');
    expect(sql).toContain('w.shop_id = :shopId');
    expect(call![1]).toEqual({ shopId: 'shop-1' });
  });

  it('no shopId filter means no warehouse clause (ALL scope)', async () => {
    await repo.list({ page: 1, pageSize: 20 });
    expect(
      qb.andWhere.mock.calls.some(([sql]) => String(sql).includes('warehouses')),
    ).toBe(false);
  });

  it('keeps user-supplied warehouse filters alongside the shop clause', async () => {
    await repo.list({
      page: 1,
      pageSize: 20,
      shopId: 'shop-1',
      fromWarehouseId: 'wh-x',
    });
    const sqls = qb.andWhere.mock.calls.map(([s]) => String(s));
    expect(sqls.some((s) => s.includes('t.from_warehouse_id = :from'))).toBe(true);
    expect(sqls.some((s) => s.includes('warehouses'))).toBe(true);
  });
});
