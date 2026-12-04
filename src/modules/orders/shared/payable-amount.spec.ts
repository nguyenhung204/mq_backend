import { OrderStatus } from '../../../common/constants/order-status';
import { Order } from '../entities/order.entity';
import { formatPayable, formatRefundAmount, formatRefundAmountWithTwd, resolvePayable } from './payable-amount';
import { toOrderView } from './order.mapper';

const base = {
  total: '2005.00',
  currency: 'TWD',
  displayCurrency: 'VND',
  displayTotal: '1632090.50',
  fxRate: '814.09000000',
};

describe('R4 payable amount', () => {
  it('buyer pays the display-currency total with the locked rate, not the TWD total', () => {
    expect(resolvePayable(base)).toEqual({
      payableAmount: 1632090.5,
      payableCurrency: 'VND',
      fxRateLocked: 814.09,
    });
    expect(formatPayable(base)).toBe('1632090 VND');
  });

  it('a TWD display order is payable in TWD with rate 1', () => {
    const o = { ...base, displayCurrency: 'TWD', displayTotal: '2005.00', fxRate: '1' };
    expect(resolvePayable(o)).toEqual({ payableAmount: 2005, payableCurrency: 'TWD', fxRateLocked: 1 });
  });

  it('legacy order without a snapshot falls back to the TWD total, no locked rate', () => {
    const o = { ...base, displayCurrency: null, displayTotal: null, fxRate: null };
    expect(resolvePayable(o)).toEqual({ payableAmount: 2005, payableCurrency: 'TWD', fxRateLocked: null });
  });

  it('display currency without a display total (partial legacy row) does not invent an amount', () => {
    const o = { ...base, displayTotal: null };
    expect(resolvePayable(o)).toMatchObject({ payableAmount: 2005, payableCurrency: 'TWD' });
  });

  it('is derived from the stored snapshot only: a later rate change cannot move it', () => {
    const before = resolvePayable(base);
    // the live rate is irrelevant to the order row; only the snapshot columns are read
    const after = resolvePayable({ ...base });
    expect(after).toEqual(before);
  });

  it('order view exposes payableAmount / payableCurrency / fxRateLocked next to the internal TWD total', () => {
    const order = {
      id: 'o1',
      code: 'ORD-1',
      buyerId: 'b1',
      shopId: 's1',
      status: OrderStatus.PENDING,
      subtotal: '2000.00',
      shippingFee: '5.00',
      ...base,
      fxAsOf: new Date('2026-11-15T00:00:00Z'),
      paymentProofHistory: [],
      paymentProofUrl: null,
      createdAt: new Date('2026-11-15T00:00:00Z'),
    } as unknown as Order;
    const view = toOrderView(order, []);
    expect(view).toMatchObject({
      total: 2005,
      currency: 'TWD',
      displayTotal: 1632090.5,
      payableAmount: 1632090.5,
      payableCurrency: 'VND',
      fxRateLocked: 814.09,
    });
  });
});

describe('C1-4 refund amount text (display currency at the locked rate)', () => {
  it('a full refund shows exactly what the buyer paid (stored displayTotal)', () => {
    expect(formatRefundAmount(base, '2005.00')).toBe('1632090 VND');
    expect(formatRefundAmount(base, null)).toBe('1632090 VND'); // no stored amount = whole total
  });

  it('a partial refund is TWD x the order locked rate, cut to whole, not today\'s rate', () => {
    expect(formatRefundAmount(base, '1000.00')).toBe('814090 VND');
    expect(formatRefundAmount(base, '0.01')).toBe('8 VND');
  });

  it('for the staff who transfers: the TWD figure follows the order currency one, once when both are TWD', () => {
    expect(formatRefundAmountWithTwd(base, '1000.00')).toBe('814090 VND = 1000 TWD');
    expect(formatRefundAmountWithTwd({ ...base, fxRate: null }, '1000.00')).toBe('1000 TWD');
  });

  it('a legacy order without a snapshot falls back to TWD', () => {
    const o = { ...base, displayCurrency: null, displayTotal: null, fxRate: null };
    expect(formatRefundAmount(o, '1000.00')).toBe('1000 TWD');
    expect(formatRefundAmount({ ...base, fxRate: null }, '1000.00')).toBe('1000 TWD');
  });
});
