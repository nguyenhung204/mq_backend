import 'reflect-metadata';
import { DividendSettlementKit, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';
import { DividendMyEstimateService } from './dividend-my-estimate.service';

const URL = process.env.TEST_DB_URL;
const Q4 = '2026Q4';

/**
 * "My slots and expected dividend" (owner view). Expected numbers are written by hand from the data below:
 *  Q4: eligible order 1000.00 (10% -> 100.00); waiting order 2000.00 - 100.00 ship = 1900.00, still inside the 7 days.
 *      slots u10 = 3, u11 = 1 (total 4), u12 none.
 *      now:   floor(10000 x 3 / 400) = 75   | u11 floor(10000 x 1 / 400) = 25
 *      with the waiting order: pool 10% x 2900.00 = 290.00 -> floor(29000 x 3 / 400) = 217 | u11 floor(29000 / 400) = 72
 */
(URL ? describe : describe.skip)('dividend: my slots and expected dividend (real Postgres)', () => {
  jest.setTimeout(120000);
  let kit: DividendSettlementKit;
  let svc: DividendMyEstimateService;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_my_estimate');
    svc = new DividendMyEstimateService(kit.ds, kit.report, kit.slots);
  });
  afterAll(async () => {
    await kit.close();
  });
  beforeEach(async () => {
    await kit.cleanSlate();
    await kit.ds.query(`ALTER TABLE dividend_rates DISABLE TRIGGER USER`);
    await kit.ds.query(`DELETE FROM dividend_rates`);
    await kit.ds.query(`ALTER TABLE dividend_rates ENABLE TRIGGER USER`);
    await kit.ds.query(`DELETE FROM orders`);
  });

  const waiting = async (total: string, shipping: string, deliveredAt: string) => {
    const id = await kit.mkOrder(total, { shipping });
    await kit.ds.query(`UPDATE orders SET sales_eligible_at = NULL, delivered_at = $2::timestamptz, paid_at = $2::timestamptz - interval '2 days' WHERE id = $1`, [id, deliveredAt]);
  };

  it('current quarter: my slots, my share now, my share if the orders inside the 7 days qualify; nothing about anybody else', async () => {
    const [u10, u11, u12] = [await kit.mkUser(10), await kit.mkUser(11), await kit.mkUser(12)];
    await kit.addSlots(u10, 3, Q4);
    await kit.addSlots(u11, 1, Q4);
    await kit.mkOrder('1000.00', { eligibleAt: '2026-10-20T04:00:00.000Z' });
    await waiting('2000.00', '100.00', '2026-11-12T04:00:00.000Z');

    const a = await svc.mine(u10, Q4);
    expect(a).toMatchObject({ quarter: Q4, locked: false, slots: 3, expiresAt: null, expiredBeforeQuarterEnd: false, settlement: null });
    expect(a.estimate).toEqual({ currentNtd: 75, withProvisionalNtd: 217 });
    const b = await svc.mine(u11, Q4);
    expect(b.estimate).toEqual({ currentNtd: 25, withProvisionalNtd: 72 });
    // an account without slots: zeros, not an error
    const c = await svc.mine(u12, Q4);
    expect(c).toMatchObject({ slots: 0, expiresAt: null, expiredBeforeQuarterEnd: false });
    expect(c.estimate).toEqual({ currentNtd: 0, withProvisionalNtd: 0 });
    // no other account, no pool, no total of slots in what an owner gets
    const text = JSON.stringify(a);
    for (const other of [u11, u12, 'example.com', 'pool', 'totalSlots', 'byAccount']) expect(text).not.toContain(other);
  });

  it('default quarter is the current one; slots that expire before the quarter end show 0 and say why', async () => {
    const u10 = await kit.mkUser(10);
    await kit.ds.query(
      `INSERT INTO dividend_slot_entries (user_id, quarter, slots, expires_at, kind, reason, created_by) VALUES ($1, $2, 99, '2026-11-29T04:00:00Z', 'SET', 'expires early', $3)`,
      [u10, Q4, kit.U(999)],
    );
    const r = await svc.mine(u10);
    expect(r.quarter).toBe(Q4);
    expect(r).toMatchObject({ slots: 0, expiresAt: '2026-11-29T04:00:00.000Z', expiredBeforeQuarterEnd: true });
    expect(r.estimate).toEqual({ currentNtd: 0, withProvisionalNtd: 0 });
  });

  it('locked and settled quarter: final share, no provisional figure, and the credited line', async () => {
    const u10 = await kit.mkUser(10);
    await kit.addSlots(u10, 2, Q3);
    await kit.mkOrder('4000.00'); // eligible 2026-08-10, inside Q3: 10% = 400.00, the only holder takes all of it
    const before = await svc.mine(u10, Q3);
    expect(before).toMatchObject({ locked: true, slots: 2, settlement: null });
    expect(before.estimate).toEqual({ currentNtd: 400, withProvisionalNtd: null });

    await kit.setSwitch(true);
    await kit.setFrom(20263);
    expect((await kit.service.runQuarter(Q3)).outcome).toBe('COMPLETED');
    const after = await svc.mine(u10, Q3);
    expect(after.settlement).toMatchObject({ status: 'CREDITED', amountTwdCents: 40000 });
    expect(after.estimate.currentNtd).toBe(400);
  });

  it('a quarter that is not shaped like 2026Q4 is refused', async () => {
    const u10 = await kit.mkUser(10);
    await expect(svc.mine(u10, '2026-Q4')).rejects.toBeDefined();
  });
});
