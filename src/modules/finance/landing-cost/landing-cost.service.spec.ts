import { LandingCostService } from './landing-cost.service';

describe('LandingCostService', () => {
  const service = new LandingCostService();

  it('aggregates items and fees into finalAmount', () => {
    const result = service.calculate({
      items: [
        { unitPrice: '10.00', quantity: 2, discount: '1.00' },
        { unitPrice: '5.00', quantity: 1 },
      ],
      shippingFee: '5.00',
      vatAmount: '1.50',
      packagingFee: '0.50',
      promoDiscount: '2.00',
    });

    // (20-1) + 5 = 24 items; +5 +1.5 +0.5 -2 = 29
    expect(result.data.breakdown.itemsSubtotal).toBe('24.00');
    expect(result.data.finalAmount).toBe('29.00');
  });

  it('avoids float drift on 0.1+0.2 and 19.99*100', () => {
    const result = service.calculate({
      items: [
        { unitPrice: '0.10', quantity: 1 },
        { unitPrice: '0.20', quantity: 1 },
        { unitPrice: '19.99', quantity: 100 },
      ],
    });

    expect(result.data.items[2].subtotal).toBe('1999.00');
    expect(result.data.breakdown.itemsSubtotal).toBe('1999.30');
    expect(result.data.finalAmount).toBe('1999.30');
  });
});
