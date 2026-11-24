/**
 * Dividend demo for the customer test: one ENDED and LOCKED quarter (2026 Q3) with slots and eligible orders, so the
 * dividend can be settled and seen in the wallets as soon as the payout is armed (two Super Admin clicks), instead of waiting
 * for 01/01/2027 (the first moment 2026 Q4 locks).
 *
 *   slots   a@mq.com 5, b@mq.com 3, c@mq.com 2  (entered by SQL: a locked quarter refuses new slots through the API)
 *   orders  DEMO-Q3-001..004, DELIVERED, paid, reward date (sales_eligible_at) inside Q3, shipping 5.00 TWD each
 *   result  sales base 18,900 + 4,980 + 1,800 + 3,200 = 28,880.00 TWD; rate 10% -> fund 2,888.00 TWD
 *           shares floor(fund x slots / 10): a 1,444  b 866  c 577 TWD, remainder 1.00 TWD (the "chênh lệch" line)
 *
 * CREATE-ONLY and idempotent: an order whose code exists is skipped, an account that already has slots in 2026 Q3 or earlier is
 * skipped, and nothing existing is changed. It needs the test accounts and the test shop (seed-test-accounts); without them it
 * does nothing and says so.
 *
 * Side effects to know (they are the point of a demo, but they are real rows):
 *  - the demo slots EXPIRE on 2026-10-01 (right after Q3 ends), so they count in Q3 only and do not carry into 2026 Q4;
 *  - the DEMO-Q3-* orders sit in the order lists and in Q3 revenue, and a MANUAL GLOBAL run for Q3 or a TEAM run for Jul-Sep would
 *    count them (inserting them fires no event, so no REFERRAL commission and no seller settlement is created);
 *  - the dividend settlement needs an FX rate no older than 7 days: update the rates at /admin/fx-rates first if the last update is older.
 */
import { DataSource } from 'typeorm';
import { OrderStatus } from '../../common/constants/order-status';
import { PaymentMethod } from '../../common/constants/payment-method';
import { OrderItem } from '../../modules/orders/entities/order-item.entity';
import { OrderStatusHistory } from '../../modules/orders/entities/order-status-history.entity';
import { Order } from '../../modules/orders/entities/order.entity';
import { Shop } from '../../modules/shops/entities/shop.entity';
import { User } from '../../modules/users/entities/user.entity';
import { Variant } from '../../modules/inventory/entities/variant.entity';
import { Warehouse } from '../../modules/inventory/entities/warehouse.entity';
import { Product } from '../../modules/products/entities/product.entity';

export const DEMO_QUARTER = '2026Q3';
/** just after 2026 Q3 ends (2026-09-30T16:00Z): counts in Q3, is expired at the end of Q4 */
export const DEMO_SLOTS_EXPIRE_AT = '2026-10-01T00:00:00.000Z';
const DOMAIN = '@mq.com';
const SHIPPING = 5;
const RMA_WINDOW_DAYS = 7;

const DEMO_SLOTS: Array<{ local: string; slots: number }> = [
  { local: 'a', slots: 5 },
  { local: 'b', slots: 3 },
  { local: 'c', slots: 2 },
];

// `unit` is the unit price at the time of the order, fixed here (not read from the variant): the demo numbers stay exactly the same
// even if someone changed the price of the product afterwards
const DEMO_ORDERS: Array<{ code: string; buyer: string; deliveredAt: string; sku: string; qty: number; unit: number }> = [
  { code: 'DEMO-Q3-001', buyer: 'mua', deliveredAt: '2026-09-02T04:00:00.000Z', sku: 'T-LAPTOP-14', qty: 1, unit: 18900 },
  { code: 'DEMO-Q3-002', buyer: 'c', deliveredAt: '2026-09-06T04:00:00.000Z', sku: 'T-EAR-ANC', qty: 2, unit: 2490 },
  { code: 'DEMO-Q3-003', buyer: 'd', deliveredAt: '2026-09-12T04:00:00.000Z', sku: 'T-TEE-M', qty: 4, unit: 450 },
  { code: 'DEMO-Q3-004', buyer: 'mua', deliveredAt: '2026-09-19T04:00:00.000Z', sku: 'T-AIRFRY-5L', qty: 1, unit: 3200 },
];

export const DIVIDEND_Q3_DEMO_ENTITIES = [User, Shop, Product, Variant, Warehouse, Order, OrderItem, OrderStatusHistory];

export interface DividendQ3DemoResult {
  skipped: string | null;
  slotRows: number;
  orders: number;
}

const money = (n: number) => n.toFixed(2);

export async function seedDividendQ3Demo(ds: DataSource, log: (m: string) => void = () => undefined): Promise<DividendQ3DemoResult> {
  const users = ds.getRepository(User);
  const byLocal = async (local: string) => users.findOne({ where: { email: `${local}${DOMAIN}` } });
  const sa = await byLocal('sa');
  const ban = await byLocal('ban');
  const shop = ban ? await ds.getRepository(Shop).findOne({ where: { ownerId: ban.id } }) : null;
  const wh = shop ? await ds.getRepository(Warehouse).findOne({ where: { shopId: shop.id, code: 'KHO-TEST' } }) : null;
  if (!sa || !ban || !shop || !wh) {
    const why = 'the test accounts / test shop are missing (run seed-test-accounts first)';
    log(`  dividend Q3 demo skipped: ${why}`);
    return { skipped: why, slotRows: 0, orders: 0 };
  }

  // ---- slots (raw SQL: the API refuses a locked quarter; the table is append-only, an INSERT is allowed)
  let slotRows = 0;
  for (const d of DEMO_SLOTS) {
    const u = await byLocal(d.local);
    if (!u) continue;
    const has: unknown[] = await ds.query(
      `SELECT 1 FROM dividend_slot_entries WHERE user_id = $1 AND quarter <= $2 LIMIT 1`,
      [u.id, DEMO_QUARTER],
    );
    if (has.length > 0) continue;
    await ds.query(
      `INSERT INTO dividend_slot_entries (user_id, quarter, slots, expires_at, kind, reason, created_by)
       VALUES ($1, $2, $3, $4, 'SET', $5, $6)`,
      [u.id, DEMO_QUARTER, d.slots, DEMO_SLOTS_EXPIRE_AT, `DEMO ${DEMO_QUARTER} (seed): demo slots, valid for ${DEMO_QUARTER} only`, sa.id],
    );
    slotRows += 1;
  }

  // ---- orders
  const orders = ds.getRepository(Order);
  const items = ds.getRepository(OrderItem);
  const history = ds.getRepository(OrderStatusHistory);
  const variants = ds.getRepository(Variant);
  const products = ds.getRepository(Product);
  let created = 0;
  for (const o of DEMO_ORDERS) {
    if (await orders.findOne({ where: { code: o.code } })) continue;
    const buyer = await byLocal(o.buyer);
    const variant = await variants.findOne({ where: { shopId: shop.id, sku: o.sku } });
    if (!buyer || !variant) continue;
    const product = await products.findOne({ where: { id: variant.productId } });
    const delivered = new Date(o.deliveredAt);
    const paidAt = new Date(delivered.getTime() - 3 * 86_400_000);
    const eligibleAt = new Date(delivered.getTime() + RMA_WINDOW_DAYS * 86_400_000);
    const lineTotal = o.unit * o.qty;
    const order = await orders.save(
      orders.create({
        regionCode: 'TW',
        code: o.code,
        buyerId: buyer.id,
        shopId: shop.id,
        status: OrderStatus.DELIVERED,
        subtotal: money(lineTotal),
        shippingFee: money(SHIPPING),
        total: money(lineTotal + SHIPPING),
        currency: 'TWD',
        paymentMethod: PaymentMethod.OFF_PLATFORM,
        shippingAddress: { fullName: 'Demo Q3', phone: '0900000000', line1: '1 Demo Road', city: 'Taipei', country: 'TW' },
        note: `[SEED] ${DEMO_QUARTER} dividend demo order`,
        cancelReason: null,
        paidAt,
        deliveredAt: delivered,
        salesEligibleAt: eligibleAt,
        createdAt: new Date(paidAt.getTime() - 86_400_000),
      }),
    );
    await items.save(
      items.create({
        orderId: order.id,
        variantId: variant.id,
        warehouseId: wh.id,
        productId: variant.productId,
        sku: variant.sku,
        titleSnapshot: product?.title ?? variant.sku,
        imageSnapshot: product?.images?.[0] ?? null,
        unitPrice: money(o.unit),
        quantity: o.qty,
        lineTotal: money(lineTotal),
      }),
    );
    const steps: Array<[OrderStatus | null, OrderStatus]> = [
      [null, OrderStatus.PENDING],
      [OrderStatus.PENDING, OrderStatus.PAID],
      [OrderStatus.PAID, OrderStatus.CONFIRMED],
      [OrderStatus.CONFIRMED, OrderStatus.PACKED],
      [OrderStatus.PACKED, OrderStatus.SHIPPED],
      [OrderStatus.SHIPPED, OrderStatus.DELIVERED],
    ];
    for (const [from, to] of steps) {
      await history.save(history.create({ orderId: order.id, fromStatus: from, toStatus: to, actorId: buyer.id, note: '[SEED]' }));
    }
    created += 1;
  }

  log(`  dividend ${DEMO_QUARTER} demo: ${slotRows} slot rows, ${created} orders created (existing ones left untouched)`);
  return { skipped: null, slotRows, orders: created };
}
