import { buildPrivateKeyPolicy } from './private-key-policy';

describe('buildPrivateKeyPolicy (P4)', () => {
  const P = '/api/v1';

  it('signs order/rma keys only on order and rma routes', () => {
    const orders = buildPrivateKeyPolicy(`${P}/orders/abc?x=1`, 'u1');
    expect(orders('orders/o1/payment-proof/a.webp')).toBe(true);
    expect(orders('rma/r1/evidence/a.webp')).toBe(true);
    expect(orders('backups/2026/a.zip')).toBe(false);
    expect(orders('shop-documents/u1/a.pdf')).toBe(false);
  });

  it('does NOT sign order proofs in a shop response (qrUrl oracle)', () => {
    for (const url of [
      `${P}/shops/me`,
      `${P}/shops/s1/payment-profile`,
      `${P}/shops/s1/storefront`,
      `${P}/seller/dashboard`,
      `${P}/users/me`,
      `${P}/wallet`,
    ]) {
      const can = buildPrivateKeyPolicy(url, 'u1');
      expect({ url, ok: can('orders/o1/payment-proof/a.webp') }).toEqual({
        url,
        ok: false,
      });
      expect({ url, ok: can('rma/r1/evidence/a.webp') }).toEqual({ url, ok: false });
    }
  });

  it('shop documents: owner on /shops, any key on /admin/shops', () => {
    const own = buildPrivateKeyPolicy(`${P}/shops/me`, 'u1');
    expect(own('shop-documents/u1/a.pdf')).toBe(true);
    expect(own('shop-documents/u2/a.pdf')).toBe(false);
    const anon = buildPrivateKeyPolicy(`${P}/shops/me`, undefined);
    expect(anon('shop-documents/u1/a.pdf')).toBe(false);
    const admin = buildPrivateKeyPolicy(`${P}/admin/shops/s1`, 'staff');
    expect(admin('shop-documents/u2/a.pdf')).toBe(true);
  });

  it('reports: only the requesting user own export on /finance/reports', () => {
    const can = buildPrivateKeyPolicy(`${P}/finance/reports/export`, 'u1');
    expect(can('reports/finance/u1/x.csv')).toBe(true);
    expect(can('reports/finance/u2/x.csv')).toBe(false);
  });

  it('backups only on /admin/backups', () => {
    expect(buildPrivateKeyPolicy(`${P}/admin/backups`, 'u')('backups/2026/a.zip')).toBe(true);
    expect(buildPrivateKeyPolicy(`${P}/orders`, 'u')('backups/2026/a.zip')).toBe(false);
  });

  it('rejects traversal and unknown routes', () => {
    expect(buildPrivateKeyPolicy(`${P}/orders`, 'u')('orders/../backups/a.zip')).toBe(false);
    expect(buildPrivateKeyPolicy(undefined, 'u')('orders/o1/a.webp')).toBe(false);
  });

  it('P10: a query string does not change the route family', () => {
    expect(
      buildPrivateKeyPolicy(`${P}/orders?page=1&pageSize=20`, 'u1')(
        'orders/o1/p.webp',
      ),
    ).toBe(true);
    expect(
      buildPrivateKeyPolicy(`${P}/shops/me?x=/orders/1`, 'u1')(
        'orders/o1/p.webp',
      ),
    ).toBe(false);
  });

  it('P07: owner-scoped keys are never signed when the user id is unknown', () => {
    for (const url of [`${P}/shops/me`, `${P}/finance/reports/export`]) {
      const can = buildPrivateKeyPolicy(url, undefined);
      expect(can('shop-documents/u1/x.pdf')).toBe(false);
      expect(can('reports/finance/u1/x.csv')).toBe(false);
      expect(can('shop-documents//x.pdf')).toBe(false);
    }
  });
});
