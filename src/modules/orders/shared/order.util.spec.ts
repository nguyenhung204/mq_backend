import {
  generateOrderCode,
  isOrderCodeCollision,
} from './order.util';

describe('order.util', () => {
  it('generateOrderCode keeps the ORD-YYYYMMDD- prefix with an 8 hex suffix', () => {
    const code = generateOrderCode(new Date('2026-11-12T10:00:00Z'));
    expect(code).toMatch(/^ORD-20261112-[0-9A-F]{8}$/);
  });

  it('generateOrderCode does not repeat in 5000 draws on the same day', () => {
    const now = new Date('2026-11-12T10:00:00Z');
    const set = new Set(Array.from({ length: 5000 }, () => generateOrderCode(now)));
    expect(set.size).toBe(5000);
  });

  it('isOrderCodeCollision only matches unique violations on code', () => {
    expect(
      isOrderCodeCollision({
        driverError: { code: '23505', constraint: 'uq_orders_code' },
      }),
    ).toBe(true);
    expect(
      isOrderCodeCollision({ code: '23505', detail: 'Key (code)=(X) exists' }),
    ).toBe(true);
    expect(
      isOrderCodeCollision({
        driverError: { code: '23505', constraint: 'uq_payout_items_settlement' },
      }),
    ).toBe(false);
    expect(isOrderCodeCollision({ code: '40001' })).toBe(false);
    expect(isOrderCodeCollision(null)).toBe(false);
  });
});
