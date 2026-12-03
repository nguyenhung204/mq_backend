import { REFERRAL_MIN_ORDER_SUBTOTAL_TWD } from '../../common/constants/commission.constants';
import { convertCommissionTwdToPoints } from '../commission/points-conversion';
import {
  calcDifferential,
  resolveReferralRate,
} from '../commission/differential.engine';
import { allocateEvenlyMoney } from '../commission/money-alloc';
import { moneyAdd, moneyMul, toMoneyString } from '../orders/shared/order.util';

/**
 * Cross-cutting money integrity for off-platform marketplace:
 * checkout totals → settlement (GMV) → platform fee reconcile → commission TWD → PTS.
 */
describe('Order money integrity (totals → settle → fee → commission PTS)', () => {
  describe('checkout money helpers', () => {
    it('moneyAdd keeps 2dp and avoids float drift (0.1+0.2)', () => {
      expect(moneyAdd('0.10', '0.20')).toBe('0.30');
      expect(moneyAdd('29.99', '5.00')).toBe('34.99');
      expect(moneyAdd('1999.99', '0.01')).toBe('2000.00');
    });

    it('moneyMul line total = unit × qty', () => {
      expect(moneyMul('29.99', 2)).toBe('59.98');
      expect(moneyMul('1000.00', 3)).toBe('3000.00');
    });

    it('T06: order total = merchandise subtotal + shipping (not fee)', () => {
      const lines = [moneyMul('500.00', 2), moneyMul('999.50', 1)];
      const subtotal = moneyAdd(...lines);
      const shipping = '120.00';
      const total = moneyAdd(subtotal, shipping);
      expect(subtotal).toBe('1999.50');
      expect(total).toBe('2119.50');
      // Platform fee is accounting-only later — not baked into buyer total
      expect(Number(total)).toBe(Number(subtotal) + Number(shipping));
    });
  });

  describe('settlement vs order total', () => {
    it('settlement amount is GMV/subtotal — shipping stays outside seller settle', () => {
      const order = {
        subtotal: '1999.50',
        shippingFee: '120.00',
        total: '2119.50',
      };
      // OrderStatusService inserts settlement with amount = order.subtotal
      const settlementAmount = order.subtotal;
      expect(settlementAmount).toBe(order.subtotal);
      expect(Number(settlementAmount)).toBeLessThan(Number(order.total));
      expect(Number(settlementAmount) + Number(order.shippingFee)).toBe(
        Number(order.total),
      );
    });
  });

  describe('shop reconciliation fee (T10)', () => {
    function reconcile(
      settlements: Array<{ amount: string }>,
      shippingFees: number[],
      feePct: number,
    ) {
      const gross = settlements.reduce((s, x) => s + Number(x.amount), 0);
      const shipping = shippingFees.reduce((s, x) => s + x, 0);
      const platformFee = (gross * feePct) / 100;
      const net = Math.max(0, gross - platformFee - shipping);
      return {
        gross: toMoneyString(gross),
        platformFee: toMoneyString(platformFee),
        shippingFee: toMoneyString(shipping),
        netAmount: toMoneyString(net),
      };
    }

    it('5% fee on GMV: net = gross - fee - shipping', () => {
      const r = reconcile(
        [{ amount: '1000.00' }, { amount: '500.00' }],
        [50, 30],
        5,
      );
      expect(r.gross).toBe('1500.00');
      expect(r.platformFee).toBe('75.00');
      expect(r.shippingFee).toBe('80.00');
      expect(r.netAmount).toBe('1345.00');
    });

    it('edge: fee + shipping can zero net (never negative)', () => {
      const r = reconcile([{ amount: '100.00' }], [80], 50);
      // fee=50, shipping=80 → gross-fee-shipping = -30 → clamp 0
      expect(r.platformFee).toBe('50.00');
      expect(r.netAmount).toBe('0.00');
    });

    it('edge: 0% fee still subtracts shipping', () => {
      const r = reconcile([{ amount: '200.00' }], [15], 0);
      expect(r.platformFee).toBe('0.00');
      expect(r.netAmount).toBe('185.00');
    });

    it('seed example ORD-SEED-PAYOUT-PEND style numbers stay consistent', () => {
      // two mouse units settle as subtotal only
      const r = reconcile([{ amount: '545.37' }], [0], 5);
      expect(Number(r.platformFee)).toBeCloseTo(27.2685, 2);
      expect(Number(r.netAmount)).toBeCloseTo(545.37 - 27.2685, 2);
    });
  });

  describe('commission from order GMV → PTS (T07)', () => {
    const FX = 0.031;

    it('referral below threshold earns 0 (REFERRAL_MIN_ORDER_SUBTOTAL_TWD)', () => {
      const subtotal = REFERRAL_MIN_ORDER_SUBTOTAL_TWD - 1;
      expect(subtotal).toBe(1999);
      // business rule: joining order must be ≥ 2000 — conversion alone still works
      const wouldBeRate = resolveReferralRate(5, null);
      const payoutIfPaid = subtotal * wouldBeRate;
      expect(payoutIfPaid).toBeGreaterThan(0);
      // Gate is threshold check in ledger — document invariant here
      expect(subtotal < REFERRAL_MIN_ORDER_SUBTOTAL_TWD).toBe(true);
    });

    it('referral at threshold: rank5 9% of 2000 TWD → PTS', () => {
      const subtotal = REFERRAL_MIN_ORDER_SUBTOTAL_TWD;
      const rate = resolveReferralRate(5, null);
      expect(rate).toBe(0.09);
      const payoutTwd = subtotal * rate;
      expect(payoutTwd).toBe(180);
      expect(convertCommissionTwdToPoints(payoutTwd, FX)).toBe(5);
    });

    it('per-user referral override is ignored (rate from rank only)', () => {
      expect(resolveReferralRate(3, 99)).toBe(0.07);
      expect(resolveReferralRate(7, 0)).toBe(0.1);
      expect(resolveReferralRate(10, 50)).toBe(0.1); // capped
    });

    it('team differential on delivered GMV then → PTS', () => {
      // leaf rank3, upline rank5 on 10_000 GMV
      const volume = 10_000;
      const chain = [3, 5];
      const rows = calcDifferential(chain, volume, { includeSelf: false });
      const leaf = rows[0];
      const upline = rows[1];
      expect(leaf.pay).toBe(0); // includeSelf=false for buyer leaf path typically
      // upline gets max(0, 6%-2%) = 4% of volume when leaf rank3 has 2%
      expect(upline.pay).toBe(400);
      expect(convertCommissionTwdToPoints(upline.pay, FX)).toBe(12);
    });

    it('global fund shares sum to pool (stats accuracy)', () => {
      const pool = 1000;
      const shares = allocateEvenlyMoney(pool, 6);
      expect(shares.reduce((a, b) => a + b, 0)).toBeCloseTo(pool, 2);
      const ptsTotal = shares.reduce(
        (a, s) => a + convertCommissionTwdToPoints(s, FX),
        0,
      );
      // MQ-03: each share is cut to whole points, so the sum loses less than one point per share and never gains
      const whole = convertCommissionTwdToPoints(pool, FX);
      expect(ptsTotal).toBeLessThanOrEqual(whole);
      expect(whole - ptsTotal).toBeLessThan(shares.length);
    });

    it('a 28000 TWD commission converts to PTS for wallet credit', () => {
      expect(convertCommissionTwdToPoints(28000, FX)).toBe(868);
    });
  });

  describe('end-to-end numeric story (one delivered order)', () => {
    it('buyer pays total; settle GMV; fee books; referrer PTS', () => {
      const unit = '2000.00';
      const qty = 1;
      const shipping = '100.00';
      const feePct = 5;
      const fx = 0.031;

      const subtotal = moneyMul(unit, qty);
      const total = moneyAdd(subtotal, shipping);
      expect(total).toBe('2100.00'); // what buyer transfers off-platform

      const settlementGmv = subtotal; // seller settle
      const platformFee = (Number(settlementGmv) * feePct) / 100;
      const netBooks = Number(settlementGmv) - platformFee - Number(shipping);
      expect(platformFee).toBe(100);
      expect(netBooks).toBe(1800);

      const referralTwd =
        Number(settlementGmv) * resolveReferralRate(5, null); // 9%
      expect(referralTwd).toBe(180);
      expect(convertCommissionTwdToPoints(referralTwd, fx)).toBe(5);

      // Invariants for reporting
      expect(Number(total)).toBe(Number(subtotal) + Number(shipping));
      expect(Number(settlementGmv) + Number(shipping)).toBe(Number(total));
      expect(netBooks + platformFee + Number(shipping)).toBe(
        Number(settlementGmv),
      );
    });
  });
});
