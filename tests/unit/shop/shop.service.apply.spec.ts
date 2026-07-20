import {
  applyPendingShop,
  createShopStack,
  registerVerifiedBuyer,
} from '../../helpers/shop.stack';

describe('ShopService.apply (US1)', () => {
  it('creates PENDING shop and notifies admin', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'seller1@example.com');
    const shop = await applyPendingShop(stack, buyer.user.id);
    expect(shop.status).toBe('PENDING');
    expect(stack.notify.listJobs().some((j) => j.type === 'shop.notify.admin.new_application')).toBe(
      true,
    );
    expect(
      stack.mail.listJobs().some(
        (j) => j.type === 'SHOP_APPLICATION_NEW' && j.to === 'admin@example.com',
      ),
    ).toBe(true);
    expect(
      stack.store.notificationOutbox.some(
        (o) => o.event === 'shop.application.submitted' && o.status === 'DONE',
      ),
    ).toBe(true);
    expect(stack.store.events.some((e) => e.name === 'shop.application.submitted')).toBe(true);
  });

  it('blocks second PENDING/APPROVED shop for same owner', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'oneshop@example.com');
    await applyPendingShop(stack, buyer.user.id, { name: 'Shop A', taxId: '111' });
    await expect(
      applyPendingShop(stack, buyer.user.id, { name: 'Shop B', taxId: '222' }),
    ).rejects.toMatchObject({ response: { code: 'ONE_SHOP_ONLY' } });
  });

  it('blocks duplicate shop name', async () => {
    const stack = createShopStack();
    const a = await registerVerifiedBuyer(stack, 'a@example.com');
    const b = await registerVerifiedBuyer(stack, 'b@example.com');
    await applyPendingShop(stack, a.user.id, { name: 'Unique Name', taxId: '100' });
    await expect(
      applyPendingShop(stack, b.user.id, { name: 'unique name', taxId: '200' }),
    ).rejects.toMatchObject({ response: { code: 'SHOP_NAME_EXISTS' } });
  });

  it('blocks duplicate taxId in same country', async () => {
    const stack = createShopStack();
    const a = await registerVerifiedBuyer(stack, 't1@example.com');
    const b = await registerVerifiedBuyer(stack, 't2@example.com');
    await applyPendingShop(stack, a.user.id, { name: 'Tax A', taxId: '999', countryCode: 'VN' });
    await expect(
      applyPendingShop(stack, b.user.id, { name: 'Tax B', taxId: '999', countryCode: 'VN' }),
    ).rejects.toMatchObject({ response: { code: 'TAX_ID_EXISTS' } });
  });

  it('allows same taxId in different country', async () => {
    const stack = createShopStack();
    const a = await registerVerifiedBuyer(stack, 'c1@example.com');
    const b = await registerVerifiedBuyer(stack, 'c2@example.com');
    await applyPendingShop(stack, a.user.id, { name: 'VN Shop', taxId: '555', countryCode: 'VN' });
    const shop = await applyPendingShop(stack, b.user.id, {
      name: 'TW Shop',
      taxId: '555',
      countryCode: 'TW',
    });
    expect(shop.status).toBe('PENDING');
  });

  it('rejects invalid tax id', async () => {
    const stack = createShopStack();
    const buyer = await registerVerifiedBuyer(stack, 'badtax@example.com');
    await expect(
      applyPendingShop(stack, buyer.user.id, { taxId: 'ABC' }),
    ).rejects.toMatchObject({ response: { code: 'TAX_ID_INVALID' } });
  });

  it('allows tax id up to 15 digits; rejects 16', async () => {
    const stack = createShopStack();
    const a = await registerVerifiedBuyer(stack, 'tax15@example.com');
    const ok = await applyPendingShop(stack, a.user.id, {
      name: 'Tax15 Shop',
      taxId: '123456789012345',
    });
    expect(ok.status).toBe('PENDING');

    const b = await registerVerifiedBuyer(stack, 'tax16@example.com');
    await expect(
      applyPendingShop(stack, b.user.id, {
        name: 'Tax16 Shop',
        taxId: '1234567890123456',
      }),
    ).rejects.toMatchObject({ response: { code: 'TAX_ID_INVALID' } });
  });
});
