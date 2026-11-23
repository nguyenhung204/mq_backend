import { createHash, randomUUID } from 'crypto';
import { Actor, AuthzApp } from './authz-app-kit';

/**
 * A small two-shop marketplace for the permission / IDOR specs. Everything is inserted with plain SQL (the entity sync builds
 * a schema without foreign keys, so only the columns the code reads are filled). Side A and side B are twins: every owned
 * resource exists once per side, with a distinctive sentinel string in a free-text column so a body scan can tell whose data
 * a response carries.
 */
export type Side = 'A' | 'B';

export interface SideWorld {
  side: Side;
  shopId: string;
  owner: Actor; // SELLER, owns the shop
  buyer: Actor; // the BUYER of this side: every order / RMA / wallet row below belongs to this buyer and this shop
  warehouseId: string;
  warehouseId2: string;
  productId: string;
  hiddenProductId: string;
  variantId: string;
  sku: string;
  slipId: string;
  transferId: string;
  promotionId: string;
  orderId: string; // PENDING with a proof, OFF_PLATFORM
  paidOrderId: string; // PAID
  deliveredOrderId: string; // DELIVERED (RMA / review source)
  rmaId: string; // REQUESTED on the delivered order ('' when built with rma:false)
  refundCaseId: string; // OPEN, on that RMA ('' when built with rma:false)
  payoutRequestId: string; // wallet withdrawal of the buyer
  sellerPayoutId: string;
  notificationId: string;
  reviewId: string;
  dividendItemId: string;
  sentinel: string; // text planted in every free-text column of this side
  staff: { wh: Actor; cs: Actor; acc: Actor }; // shop staff (users.shop_id = this shop)
}

export interface World {
  A: SideWorld;
  B: SideWorld;
  admin: Actor;
  superAdmin: Actor;
  platform: { wh: Actor; cs: Actor; acc: Actor };
}

export interface SideOpts {
  /** false: the delivered order has no RMA / refund case yet (a buyer may open one) */
  rma?: boolean;
}

export const sentinelOf = (side: Side) => `SENTINEL-${side}-${createHash('sha256').update(side).digest('hex').slice(0, 8)}`;

/**
 * One side of the marketplace. Every call creates NEW users, a NEW shop and NEW rows, so a test that mutates its fixtures never
 * shares them with another test (jest --randomize, repeated runs).
 */
export async function buildSide(t: AuthzApp, side: Side, opts: SideOpts = {}): Promise<SideWorld> {
  const { ins, mkUser } = t;
  const withRma = opts.rma !== false;
  const sentinel = sentinelOf(side);
  const owner = await mkUser({ roles: ['SELLER'], fullName: `Owner ${sentinel}` });
  const buyer = await mkUser({ roles: ['BUYER'], fullName: `Buyer ${sentinel}` });
  const shopId = await ins('shops', {
    owner_id: owner.id,
    name: `Shop ${sentinel} ${randomUUID().slice(0, 6)}`,
    tax_id: randomUUID().slice(0, 10),
    country_code: 'TW',
    document_url: `https://files.test/doc-${side}.pdf`,
    status: 'APPROVED',
    bank_info: { bankName: 'Bank', accountNumber: `ACC-${sentinel}`, accountName: `Holder ${sentinel}` },
  });
  const mkStaff = (role: string) => mkUser({ roles: [role], shopId, fullName: `${role} ${sentinel}` });
  const staff = { wh: await mkStaff('WAREHOUSE'), cs: await mkStaff('CS'), acc: await mkStaff('ACCOUNTANT') };
  const tag = randomUUID().replace(/-/g, '').slice(0, 12); // codes are unique per table (6 hex chars collided now and then over thousands of sides)
  const warehouseId = await ins('warehouses', { shop_id: shopId, code: `WH-${tag}-1`, country_code: 'TW' });
  const warehouseId2 = await ins('warehouses', { shop_id: shopId, code: `WH-${tag}-2`, country_code: 'TW' });
  const productId = await ins('products', {
    shop_id: shopId, title: `Product ${sentinel}`, description: `Desc ${sentinel}`, category_id: 'cat-x', status: 'ACTIVE',
  });
  const hiddenProductId = await ins('products', {
    shop_id: shopId, title: `Hidden ${sentinel}`, description: `Desc ${sentinel}`, category_id: 'cat-x', status: 'HIDDEN',
  });
  const sku = `SKU-${tag}`;
  const variantId = await ins('inventory_variants', { shop_id: shopId, product_id: productId, sku, selling_price: '100.00' });
  await ins('warehouse_inventories', { warehouse_id: warehouseId, variant_id: variantId, available_stock: 50, reserved_stock: 5 });
  const slipId = await ins('inventory_slips', {
    code: `SLIP-${tag}`, shop_id: shopId, type: 'IN', status: 'PENDING', warehouse_code: `WH-${tag}-1`,
    location_note: sentinel, created_by_user_id: owner.id,
  });
  await ins('inventory_slip_items', { slip_id: slipId, sku, quantity: 3 });
  const transferId = await ins('inventory_transfers', {
    code: `TR-${tag}`, from_warehouse_id: warehouseId, to_warehouse_id: warehouseId2, status: 'PENDING',
    created_by_user_id: owner.id, shipping_note: sentinel,
  });
  await ins('inventory_transfer_items', { transfer_id: transferId, sku, quantity: 2 });
  const promotionId = await ins('promotions', {
    shop_id: shopId, created_by_user_id: owner.id, name: `Promo ${sentinel}`, type: 'PERCENT', discount_value: '10',
    start_at: new Date('2026-01-01T00:00:00Z'), end_at: new Date('2027-01-01T00:00:00Z'), scope_type: 'ALL', status: 'PENDING',
  });
  const mkOrder = async (status: string, extra: Record<string, unknown> = {}) => {
    const oid = await ins('orders', {
      code: `ORD-${randomUUID().slice(0, 8)}`, buyer_id: buyer.id, shop_id: shopId, status, subtotal: '100.00',
      shipping_fee: '5.00', total: '105.00', payment_method: 'OFF_PLATFORM', region_code: 'TW',
      shipping_address: JSON.stringify({ fullName: `Recipient ${sentinel}`, phone: '0900', line1: `Street ${sentinel}`, city: 'Taipei' }),
      note: `Note ${sentinel}`, ...extra,
    });
    await ins('order_items', {
      order_id: oid, variant_id: variantId, warehouse_id: warehouseId, product_id: productId, sku,
      title_snapshot: `Item ${sentinel}`, unit_price: '100.00', quantity: 1, line_total: '100.00',
    });
    return oid;
  };
  const orderId = await mkOrder('PENDING', { payment_proof_url: `https://files.test/proof-${side}.webp`, payment_proof_uploaded_at: new Date() });
  const paidOrderId = await mkOrder('PAID', { paid_at: new Date() });
  const deliveredOrderId = await mkOrder('DELIVERED', { paid_at: new Date(), delivered_at: new Date() });

  let rmaId = '';
  let refundCaseId = '';
  if (withRma) {
    rmaId = await ins('rma_requests', {
      order_id: deliveredOrderId, buyer_id: buyer.id, shop_id: shopId, status: 'REQUESTED', reason: `Reason ${sentinel}`,
      bank_info: JSON.stringify({ bankName: 'B', accountNumber: `RMA-${sentinel}`, accountName: 'N' }),
    });
    // the refund-case guards want the case and its first event in ONE transaction (deferred constraint triggers)
    refundCaseId = randomUUID();
    await t.ds.transaction(async (m) => {
      await m.query(
        `INSERT INTO refund_cases (id, order_id, source_type, source_id, shop_id, buyer_id, amount_cents, currency, status, event_seq)
         VALUES ($1,$2,'RMA',$3,$4,$5,10500,'TWD','OPEN',1)`,
        [refundCaseId, deliveredOrderId, rmaId, shopId, buyer.id],
      );
      await m.query(
        `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, to_status, amount_cents) VALUES ($1,1,'CREATED','SYSTEM','OPEN',10500)`,
        [refundCaseId],
      );
    });
  }

  const walletId = await ins('wallets', { user_id: buyer.id, available_balance: '500.00', frozen_balance: '0' });
  await ins('wallet_transactions', {
    wallet_id: walletId, user_id: buyer.id, direction: 'CREDIT', reason: 'COMMISSION', amount: '500.00',
    available_after: '500.00', frozen_after: '0', meta: { sentinel },
  });
  const payoutRequestId = await ins('payout_requests', {
    user_id: buyer.id, amount: '100.00', bank_info: { bankName: 'B', accountNumber: `PAY-${sentinel}`, accountName: 'N' }, status: 'PENDING',
  });
  const sellerPayoutId = await ins('seller_payouts', {
    shop_id: shopId, period_start: new Date('2026-10-01T00:00:00Z'), period_end: new Date('2026-10-31T00:00:00Z'),
    gross_revenue: '100', platform_fee: '5', shipping_fee: '0', net_amount: '95', status: 'PENDING', created_by_user_id: owner.id,
  });
  const notificationId = await ins('notifications', { title: `Notice ${sentinel}`, body: `Body ${sentinel}`, type: 'GENERIC' });
  await ins('notification_targets', { notification_id: notificationId, target_type: 'USER', target_value: buyer.id });
  const reviewId = await ins('product_reviews', {
    product_id: productId, shop_id: shopId, buyer_id: buyer.id, order_id: deliveredOrderId, rating: 5, comment: `Review ${sentinel}`, status: 'VISIBLE',
  });
  // dividend items may only be born under a RUNNING settlement (DB guard)
  await t.ds.query(
    `INSERT INTO dividend_settlements (quarter, status, pool_cents, remainder_cents, total_slots, item_count, tax_bps, rate_intervals, fx_rate, point_usd_value, lock_at, snapshot_at, report_hash)
     SELECT '2026Q3','RUNNING',100000,0,2,0,0,'[]'::jsonb,1,1,'2026-10-01','2026-10-01',$1
     WHERE NOT EXISTS (SELECT 1 FROM dividend_settlements WHERE quarter = '2026Q3')`,
    ['a'.repeat(64)],
  );
  const dividendItemId = await ins('dividend_settlement_items', {
    quarter: '2026Q3', user_id: buyer.id, slots: 1, amount_twd_cents: 1000, points: '1.0', status: 'PENDING', meta: { sentinel },
  });
  return {
    side, shopId, owner, buyer, warehouseId, warehouseId2, productId, hiddenProductId, variantId, sku, slipId, transferId, promotionId,
    orderId, paidOrderId, deliveredOrderId, rmaId, refundCaseId, payoutRequestId, sellerPayoutId, notificationId, reviewId,
    dividendItemId, sentinel, staff,
  };
}

export async function buildWorld(t: AuthzApp): Promise<World> {
  const A = await buildSide(t, 'A');
  const B = await buildSide(t, 'B');
  const admin = await t.mkUser({ roles: ['ADMIN'] });
  const superAdmin = await t.mkUser({ roles: ['SUPER_ADMIN'] });
  const platform = {
    wh: await t.mkUser({ roles: ['WAREHOUSE'] }),
    cs: await t.mkUser({ roles: ['CS'] }),
    acc: await t.mkUser({ roles: ['ACCOUNTANT'] }),
  };
  return { A, B, admin, superAdmin, platform };
}
