import 'reflect-metadata';
import { DividendSettlementKit, openDividendSettlementDb, Q3 } from '../../common/testing/dividend-settlement-kit';

const URL = process.env.TEST_DB_URL;
const Q4 = '2026Q4';

/**
 * Spec 11/11 s2.4 "thuong du kien": delivered orders still inside the 7-day return window are shown apart from the real figures.
 * The expected numbers are written by hand from the data below, not computed by the service.
 */
(URL ? describe : describe.skip)('dividend report: provisional reward (real Postgres)', () => {
  jest.setTimeout(120000);
  let kit: DividendSettlementKit;
  beforeAll(async () => {
    kit = await openDividendSettlementDb('t_prov_report');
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

  /** an order still in its return window: delivered, no reward date yet */
  const waiting = async (total: string, shipping: string, deliveredAt: string, status = 'DELIVERED') => {
    const id = await kit.mkOrder(total, { shipping, status });
    await kit.ds.query(`UPDATE orders SET sales_eligible_at = NULL, delivered_at = $2 WHERE id = $1`, [id, deliveredAt]);
    return id;
  };

  it('counts only waiting DELIVERED orders whose reward date falls in the quarter, and never changes the real figures', async () => {
    await kit.addSlots(await kit.mkUser(10), 10, Q4);
    // real: eligible 2026-10-20, base 1000.00
    await kit.mkOrder('1000.00', { eligibleAt: '2026-10-20T04:00:00.000Z' });
    // waiting, delivered 11-12 -> reward date 11-19 (in Q4): base 2000 - 100 = 1900.00
    await waiting('2000.00', '100.00', '2026-11-12T04:00:00.000Z');
    // waiting, delivered 12-28 -> reward date 2027-01-04 (next quarter): left out
    await waiting('5000.00', '0.00', '2026-12-28T04:00:00.000Z');
    // cancelled while waiting: left out
    await waiting('7000.00', '0.00', '2026-11-12T04:00:00.000Z', 'CANCELLED');

    const rep = await kit.report.report(Q4);

    // real figures: only the first order, 10% of 1000.00 = 100.00
    expect(rep.totals.salesBaseCents).toBe(100_000);
    expect(rep.totals.poolCents).toBe(10_000);
    // provisional: one order, base 1900.00; pool with it 10% of 2900.00 = 290.00, so +190.00
    expect(rep.provisional.orderCount).toBe(1);
    expect(rep.provisional.salesBaseCents).toBe(190_000);
    expect(rep.provisional.extraPoolCents).toBe(19_000);
    expect(rep.provisional.poolWithProvisionalCents).toBe(29_000);
    expect(rep.provisional.returnWindowDays).toBe(7);
    // nothing was written
    expect(await kit.ds.query(`SELECT 1 FROM dividend_settlements`)).toHaveLength(0);
  });

  it('is 0 for a quarter with no waiting order and for a quarter that is already locked', async () => {
    await kit.addSlots(await kit.mkUser(10), 10, Q4);
    expect((await kit.report.report(Q4)).provisional).toMatchObject({ orderCount: 0, salesBaseCents: 0, extraPoolCents: 0 });
    // 2026Q3 is locked at the kit clock: an order whose reward date would fall in it is not projected
    await waiting('3000.00', '0.00', '2026-09-20T04:00:00.000Z');
    expect((await kit.report.report(Q3)).provisional).toMatchObject({ orderCount: 0, salesBaseCents: 0 });
  });
});
