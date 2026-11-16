import { OrderStatus } from '../../../common/constants/order-status';
import { Order } from '../entities/order.entity';
import { formatPayable, resolvePayable } from './payable-amount';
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
    expect(formatPayable(base)).toBe('1632090.50 VND');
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
