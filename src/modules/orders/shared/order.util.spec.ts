import {
  generateOrderCode,
  isOrderCodeCollision,
  moneyAdd,
  moneyMul,
  toMoneyString,
} from './order.util';

describe('order.util', () => {
  it('generateOrderCode keeps the ORD-YYYYMMDD- prefix with an 8 hex suffix', () => {
    const code = generateOrderCode(new Date('2026-11-12T10:00:00Z'));
    expect(code).toMatch(/^ORD-20261112-[0-9A-F]{8}$/);
  });

  // 32-bit suffix: birthday collision p ~= n^2 / 2^33. 5000 draws failed ~0.3%
  // of runs; 200 draws is ~5e-6 and still catches a degenerate/constant suffix.
  it('generateOrderCode does not repeat in 200 draws on the same day', () => {
    const now = new Date('2026-11-12T10:00:00Z');
    const set = new Set(Array.from({ length: 200 }, () => generateOrderCode(now)));
    expect(set.size).toBe(200);
  });

  it('isOrderCodeCollision only matches a unique violation on orders.code', () => {
    const pg = (over: Record<string, unknown>) => ({
      driverError: {
        code: '23505',
        table: 'orders',
        constraint: 'IDX_abc',
        detail: 'Key (code)=(ORD-X) already exists.',
        ...over,
      },
    });
    expect(isOrderCodeCollision(pg({}))).toBe(true);
    // other table, same column name
    expect(isOrderCodeCollision(pg({ table: 'promotions' }))).toBe(false);
    // same table, other column containing "code"
    expect(
      isOrderCodeCollision(
        pg({ detail: 'Key (promo_code)=(X) already exists.', constraint: 'uq_orders_promo_code' }),
      ),
    ).toBe(false);
    expect(isOrderCodeCollision(pg({ code: '40001' }))).toBe(false);
    expect(isOrderCodeCollision({ code: '23505' })).toBe(false);
    expect(isOrderCodeCollision(null)).toBe(false);
  });

  it('moneyAdd and moneyMul avoid float drift (0.1+0.2, 19.99*100)', () => {
    expect(moneyAdd('0.1', '0.2')).toBe('0.30');
    expect(moneyMul('19.99', 100)).toBe('1999.00');
    expect(toMoneyString('10.5')).toBe('10.50');
    expect(() => moneyAdd('1.005', '0')).toThrow('AMOUNT_TOO_MANY_DECIMALS');
  });
});
