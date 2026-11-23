import { Actor, AuthzApp } from './authz-app-kit';
import { SideWorld, World } from './authz-world';

/**
 * The IDOR case table: one row per route that carries an id of a resource that belongs to someone. A row says who the
 * rightful actors are, what the request looks like, the state the fixture must be in, and which table row must stay untouched
 * when a stranger tries it. Routes whose id is NOT owned (public catalogue, marketing material, admin-only desks) are listed
 * with a reason in the spec's NOT_COVERED table.
 */
export type Fam = 'buyer' | 'shop';

export interface IdorCase {
  key: string; // as route-authz prints it: "GET /orders/:orderId"
  /** whose resource it is: the buyer of the side, or the shop (owner) of the side */
  res: Fam;
  params: (s: SideWorld) => Record<string, string>;
  body?: (s: SideWorld) => unknown;
  /** the actor that must get through (positive control); default: the owner of the resource family */
  owner?: (s: SideWorld, w: World) => Actor;
  /** 'ok' = 2xx; 'reach' = anything but 401/403/404/5xx and not a validation error (a state machine said "wrong state"); 'none' = no positive control possible (uploads: storage is a dead endpoint) */
  ownerMode: 'ok' | 'reach' | 'none';
  /** multipart upload instead of a JSON body */
  file?: { field: string };
  /** accounts that look related but must NOT pass either (the seller of the shop on a route that needs ALL scope) */
  extraAttackers?: (s: SideWorld) => Array<[label: string, actor: Actor]>;
  /** puts the fixture in the state the route needs */
  prep?: (t: AuthzApp, s: SideWorld) => Promise<void>;
  /** the row that must be unchanged after a stranger's write attempt: [table or table.column (default id), key] */
  touches?: (s: SideWorld) => [table: string, id: string];
  /** extra legitimate actors of the SAME side (the seller on a buyer's order), never used as attackers */
  also?: (s: SideWorld) => Actor[];
  /** the build options of the side (rma:false for routes that create an RMA) */
  side?: { rma?: boolean };
}

// SQL: force the RMA of the side into the status a route needs, with the columns that status implies
export const rmaTo = (status: string, extra: Record<string, unknown> = {}) => async (t: AuthzApp, s: SideWorld) => {
  const cols = Object.keys(extra);
  await t.ds.query(
    `UPDATE rma_requests SET status = $2${cols.map((c, i) => `, ${c} = $${i + 3}`).join('')} WHERE id = $1`,
    [s.rmaId, status, ...cols.map((c) => extra[c])],
  );
};

// SQL: the seller marked the refund as sent: event 2 and the case move in ONE transaction (the refund-case guards demand the pair)
export const caseMarkedPaid = async (t: AuthzApp, s: SideWorld) => {
  await rmaTo('REFUND_SENT', { refund_proof_url: 'https://files.test/refund-proof.webp' })(t, s);
  await t.ds.transaction(async (m) => {
    await m.query(
      `INSERT INTO refund_case_events (case_id, seq, kind, actor_role, from_status, to_status, amount_cents)
       VALUES ($1,2,'SELLER_MARK_PAID','SELLER','OPEN','SELLER_MARKED_PAID',10500)`,
      [s.refundCaseId],
    );
    await m.query(
      `UPDATE refund_cases SET status='SELLER_MARKED_PAID', event_seq=2, seller_marked_at=now(), seller_reference='REF' WHERE id=$1`,
      [s.refundCaseId],
    );
  });
};

// SQL: a refund obligation of the paid order of the side (its id is the order id: the case table has one id per route and no other fixture field to carry it)
export const obligationOn = async (t: AuthzApp, s: SideWorld) => {
  await t.ds.query(
    `INSERT INTO order_refund_obligations (id, order_id, amount, currency, reason, status) VALUES ($1,$1,'105.00','TWD',$2,'OPEN') ON CONFLICT DO NOTHING`,
    [s.paidOrderId, `cancelled ${s.sentinel}`],
  );
};

const admin = (_s: SideWorld, w: World) => w.admin;
// CONFIG_FEE (needed by mark-collected) is held by ACCOUNTANT and SUPER_ADMIN only, not ADMIN (matrix)
const superAdmin = (_s: SideWorld, w: World) => w.superAdmin;
const note = { note: 'authz probe note' };
const reason = { reason: 'authz probe reason' };
const ord = (s: SideWorld) => ({ orderId: s.orderId });
const paid = (s: SideWorld) => ({ orderId: s.paidOrderId });
const rma = (s: SideWorld) => ({ rmaId: s.rmaId });
const rc = (s: SideWorld) => ({ id: s.refundCaseId });
const row = (table: string, pick: (s: SideWorld) => string) => (s: SideWorld): [string, string] => [table, pick(s)];
const rmaRow = row('rma_requests', (s) => s.rmaId);
const prodRow = row('products', (s) => s.productId);
const orderRow = row('orders', (s) => s.orderId);
const evidence = 'https://files.test/evidence.webp';

export const IDOR_CASES: IdorCase[] = [
  // ── orders ──────────────────────────────────────────────────────────────────────────────────────────────────────
  { key: 'GET /orders/:orderId', res: 'buyer', params: ord, ownerMode: 'ok', also: (s) => [s.owner] },
  { key: 'PATCH /orders/:orderId/status', res: 'shop', params: paid, body: () => ({ status: 'CONFIRMED' }), ownerMode: 'ok', touches: row('orders', (s) => s.paidOrderId) },
  { key: 'POST /orders/:orderId/cancel', res: 'buyer', params: ord, body: () => reason, ownerMode: 'ok', touches: orderRow },
  { key: 'POST /orders/:orderId/rma', res: 'buyer', params: (s) => ({ orderId: s.deliveredOrderId }), side: { rma: false }, body: () => ({ reason: 'authz probe', bankInfo: { bankName: 'b', accountNumber: '1', accountName: 'n' } }), ownerMode: 'ok', touches: row('orders', (s) => s.deliveredOrderId) },
  { key: 'POST /orders/:orderId/payment/confirm', res: 'shop', params: ord, ownerMode: 'ok', touches: orderRow },
  { key: 'POST /orders/:orderId/payment/reject', res: 'shop', params: ord, body: () => reason, ownerMode: 'ok', touches: orderRow },
  {
    key: 'POST /orders/:orderId/payment-dispute', res: 'buyer', params: ord, body: () => reason, ownerMode: 'reach', touches: orderRow,
    // SQL: the shop rejected the bill (only then may the buyer dispute)
    prep: async (t, s) => void (await t.ds.query(`UPDATE orders SET payment_rejected_reason='bad bill', payment_reject_count=1 WHERE id=$1`, [s.orderId])),
  },
  {
    key: 'POST /orders/:orderId/fulfillment-complaint', res: 'buyer', params: paid, body: () => reason, ownerMode: 'reach', touches: row('orders', (s) => s.paidOrderId),
    // SQL: paid 4 days ago (the complaint is open after 72 hours)
    prep: async (t, s) => void (await t.ds.query(`UPDATE orders SET paid_at = now() - interval '4 days' WHERE id=$1`, [s.paidOrderId])),
  },
  // ── RMA (each action needs the RMA in its own status) ────────────────────────────────────────────────────────────
  { key: 'GET /rma/:rmaId', res: 'buyer', params: rma, ownerMode: 'ok', also: (s) => [s.owner] },
  { key: 'POST /rma/:rmaId/approve', res: 'shop', params: rma, body: () => note, ownerMode: 'ok', touches: rmaRow },
  { key: 'POST /rma/:rmaId/reject', res: 'shop', params: rma, body: () => note, ownerMode: 'ok', touches: rmaRow },
  { key: 'DELETE /rma/:rmaId/evidence', res: 'buyer', params: rma, body: () => ({ urls: [evidence] }), ownerMode: 'reach', touches: rmaRow, prep: rmaTo('REQUESTED', { evidence_urls: JSON.stringify([evidence]) }) },
  { key: 'POST /rma/:rmaId/return-shipped', res: 'buyer', params: rma, body: () => ({ trackingCode: 'TRACK123' }), ownerMode: 'ok', touches: rmaRow, prep: rmaTo('APPROVED') },
  { key: 'POST /rma/:rmaId/return-received', res: 'shop', params: rma, body: () => note, ownerMode: 'ok', touches: rmaRow, prep: rmaTo('RETURN_SHIPPED') },
  { key: 'POST /rma/:rmaId/accept-return', res: 'shop', params: rma, body: () => note, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('RETURN_RECEIVED') },
  { key: 'POST /rma/:rmaId/reject-return', res: 'shop', params: rma, body: () => note, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('RETURN_RECEIVED') },
  { key: 'POST /rma/:rmaId/dispute', res: 'buyer', params: rma, body: () => reason, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('RETURN_REJECTED') },
  { key: 'POST /rma/:rmaId/goods-return-shipped', res: 'shop', params: rma, body: () => ({ trackingCode: 'TRACK123' }), ownerMode: 'reach', touches: rmaRow, prep: rmaTo('GOODS_RETURN_PENDING') },
  { key: 'POST /rma/:rmaId/goods-return-tracking', res: 'shop', params: rma, body: () => ({ trackingCode: 'TRACK123' }), ownerMode: 'reach', touches: rmaRow, prep: rmaTo('GOODS_RETURN_PENDING') },
  { key: 'POST /rma/:rmaId/goods-return-issue', res: 'buyer', params: rma, body: () => reason, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('GOODS_RETURN_SHIPPED') },
  { key: 'POST /rma/:rmaId/confirm-goods-received', res: 'buyer', params: rma, body: () => note, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('GOODS_RETURN_SHIPPED') },
  { key: 'POST /rma/:rmaId/refund-sent', res: 'shop', params: rma, body: () => note, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('REFUND_PENDING', { refund_proof_url: 'https://files.test/refund-proof.webp' }) },
  { key: 'POST /rma/:rmaId/confirm-completed', res: 'buyer', params: rma, body: () => note, ownerMode: 'reach', touches: rmaRow, prep: rmaTo('REFUND_SENT') },
  // ── refund cases: only the two parties (a stranger must look like "no such case") ───────────────────────────────────
  { key: 'GET /refund-cases/:id', res: 'buyer', params: rc, ownerMode: 'ok', also: (s) => [s.owner] },
  { key: 'GET /admin/refund-cases/:id', res: 'shop', owner: admin, params: rc, ownerMode: 'ok' },
  { key: 'POST /refund-cases/:id/mark-paid', res: 'shop', params: rc, body: () => ({ note: 'sent', reference: 'REF1' }), ownerMode: 'reach', touches: row('refund_cases', (s) => s.refundCaseId), prep: rmaTo('REFUND_PENDING', { refund_proof_url: 'https://files.test/refund-proof.webp' }) },
  { key: 'POST /refund-cases/:id/confirm', res: 'buyer', params: rc, body: () => ({}), ownerMode: 'reach', touches: row('refund_cases', (s) => s.refundCaseId), prep: caseMarkedPaid },
  { key: 'POST /refund-cases/:id/dispute', res: 'buyer', params: rc, body: () => ({ note: 'the money did not arrive' }), ownerMode: 'ok', touches: row('refund_cases', (s) => s.refundCaseId), prep: caseMarkedPaid },
  // ── wallet / notifications / dividends ─────────────────────────────────────────────────────────────────────────────
  { key: 'GET /wallet/withdrawals/:payoutId', res: 'buyer', params: (s) => ({ payoutId: s.payoutRequestId }), ownerMode: 'ok' },
  { key: 'POST /notifications/:notificationId/read', res: 'buyer', params: (s) => ({ notificationId: s.notificationId }), body: () => ({}), ownerMode: 'ok', touches: row('notification_users.notification_id', (s) => s.notificationId) },
  { key: 'DELETE /notifications/:notificationId', res: 'buyer', params: (s) => ({ notificationId: s.notificationId }), ownerMode: 'ok', touches: row('notification_users.notification_id', (s) => s.notificationId) },
  { key: 'GET /dividend/credits/:id', res: 'buyer', params: (s) => ({ id: s.dividendItemId }), ownerMode: 'ok' },
  // ── shop-owned: inventory, products, promotions, reviews ───────────────────────────────────────────────────────────
  { key: 'GET /inventory/warehouses/:warehouseId/stock', res: 'shop', params: (s) => ({ warehouseId: s.warehouseId }), ownerMode: 'ok' },
  { key: 'GET /inventory/slips/:slipId', res: 'shop', params: (s) => ({ slipId: s.slipId }), ownerMode: 'ok' },
  { key: 'POST /inventory/slips/:slipId/approve', res: 'shop', params: (s) => ({ slipId: s.slipId }), ownerMode: 'ok', touches: row('inventory_slips', (s) => s.slipId) },
  { key: 'POST /inventory/slips/:slipId/reject', res: 'shop', params: (s) => ({ slipId: s.slipId }), ownerMode: 'ok', touches: row('inventory_slips', (s) => s.slipId) },
  { key: 'GET /inventory/transfers/:transferId', res: 'shop', params: (s) => ({ transferId: s.transferId }), ownerMode: 'ok' },
  { key: 'POST /inventory/transfers/:transferId/approve', res: 'shop', params: (s) => ({ transferId: s.transferId }), ownerMode: 'ok', touches: row('inventory_transfers', (s) => s.transferId) },
  { key: 'POST /inventory/transfers/:transferId/receive', res: 'shop', params: (s) => ({ transferId: s.transferId }), body: (s) => ({ items: [{ sku: s.sku, receivedQuantity: 2 }] }), ownerMode: 'reach', touches: row('inventory_transfers', (s) => s.transferId), prep: async (t, s) => void (await t.ds.query(`UPDATE inventory_transfers SET status='IN_TRANSIT' WHERE id=$1`, [s.transferId])) },
  { key: 'POST /inventory/transfers/:transferId/cancel', res: 'shop', params: (s) => ({ transferId: s.transferId }), ownerMode: 'ok', touches: row('inventory_transfers', (s) => s.transferId) },
  { key: 'GET /products/:productId', res: 'shop', params: (s) => ({ productId: s.productId }), ownerMode: 'ok' },
  { key: 'PATCH /products/:productId', res: 'shop', params: (s) => ({ productId: s.productId }), body: () => ({ title: 'Changed by probe' }), ownerMode: 'ok', touches: prodRow },
  { key: 'POST /products/:productId/hide', res: 'shop', params: (s) => ({ productId: s.productId }), body: () => ({}), ownerMode: 'ok', touches: prodRow },
  { key: 'POST /products/:productId/unhide', res: 'shop', params: (s) => ({ productId: s.hiddenProductId }), body: () => ({}), ownerMode: 'ok', touches: row('products', (s) => s.hiddenProductId) },
  { key: 'POST /products/:productId/variants', res: 'shop', params: (s) => ({ productId: s.productId }), body: () => ({ sku: 'PROBE-SKU', sellingPrice: '9.00' }), ownerMode: 'ok', touches: prodRow },
  { key: 'PATCH /products/:productId/variants/:variantId', res: 'shop', params: (s) => ({ productId: s.productId, variantId: s.variantId }), body: () => ({ sellingPrice: '1.00' }), ownerMode: 'ok', touches: row('inventory_variants', (s) => s.variantId) },
  { key: 'DELETE /products/:productId/images', res: 'shop', params: (s) => ({ productId: s.productId }), body: () => ({ urls: [evidence] }), ownerMode: 'reach', touches: prodRow },
  { key: 'DELETE /products/:productId/variants/:variantId/images', res: 'shop', params: (s) => ({ productId: s.productId, variantId: s.variantId }), body: () => ({ urls: [evidence] }), ownerMode: 'reach', touches: row('inventory_variants', (s) => s.variantId) },
  { key: 'GET /promotions/:promotionId', res: 'shop', params: (s) => ({ promotionId: s.promotionId }), ownerMode: 'ok' },
  { key: 'PATCH /promotions/:promotionId', res: 'shop', params: (s) => ({ promotionId: s.promotionId }), body: () => ({ name: 'Changed by probe' }), ownerMode: 'reach', touches: row('promotions', (s) => s.promotionId) },
  { key: 'PATCH /products/:productId/reviews/:reviewId', res: 'buyer', params: (s) => ({ productId: s.productId, reviewId: s.reviewId }), body: () => ({ comment: 'edited by probe' }), ownerMode: 'ok', touches: row('product_reviews', (s) => s.reviewId) },
  { key: 'DELETE /products/:productId/reviews/:reviewId', res: 'buyer', params: (s) => ({ productId: s.productId, reviewId: s.reviewId }), ownerMode: 'ok', touches: row('product_reviews', (s) => s.reviewId) },
  { key: 'POST /products/:productId/reviews/:reviewId/reply', res: 'shop', params: (s) => ({ productId: s.productId, reviewId: s.reviewId }), body: () => ({ body: 'reply probe' }), ownerMode: 'ok', touches: row('product_review_replies.review_id', (s) => s.reviewId) },
  { key: 'DELETE /products/:productId/reviews/:reviewId/reply', res: 'shop', params: (s) => ({ productId: s.productId, reviewId: s.reviewId }), ownerMode: 'reach', touches: row('product_reviews', (s) => s.reviewId) },
  // ── multipart uploads: a stranger is refused BEFORE the file is read (no positive control: storage is a dead endpoint in tests) ──
  { key: 'POST /orders/:orderId/payment-proof', res: 'buyer', params: ord, file: { field: 'proof' }, ownerMode: 'none', touches: orderRow },
  { key: 'POST /rma/:rmaId/evidence', res: 'buyer', params: rma, file: { field: 'images' }, ownerMode: 'none', touches: rmaRow },
  { key: 'POST /rma/:rmaId/refund-proof', res: 'shop', params: rma, file: { field: 'proof' }, ownerMode: 'none', touches: rmaRow, prep: rmaTo('REFUND_PENDING') },
  { key: 'POST /products/:productId/images', res: 'shop', params: (s) => ({ productId: s.productId }), file: { field: 'images' }, ownerMode: 'none', touches: prodRow },
  { key: 'POST /products/:productId/variants/:variantId/images', res: 'shop', params: (s) => ({ productId: s.productId, variantId: s.variantId }), file: { field: 'images' }, ownerMode: 'none', touches: row('inventory_variants', (s) => s.variantId) },
  { key: 'POST /products/:productId/reviews/:reviewId/images', res: 'buyer', params: (s) => ({ productId: s.productId, reviewId: s.reviewId }), file: { field: 'images' }, ownerMode: 'none', touches: row('product_reviews', (s) => s.reviewId) },
  // ── customers of a shop (VIEW_CUST_DATA: SELLER has SHOP scope: only buyers who ordered from the caller's shop) ───────────────
  { key: 'GET /cs/customers/:userId', res: 'shop', params: (s) => ({ userId: s.buyer.id }), ownerMode: 'ok' },
  { key: 'GET /cs/customers/:userId/orders', res: 'shop', params: (s) => ({ userId: s.buyer.id }), ownerMode: 'ok' },
  // ── the seller desk under /admin/* (SHOP scope): same rules, other URL ──────────────────────────────────────────────
  { key: 'GET /admin/rma/:rmaId', res: 'shop', owner: admin, params: rma, ownerMode: 'ok', extraAttackers: (s) => [['sellerA-own-shop', s.owner]] },
  { key: 'POST /admin/rma/:rmaId/approve', res: 'shop', params: rma, body: () => note, ownerMode: 'ok', touches: rmaRow },
  { key: 'POST /admin/rma/:rmaId/reject', res: 'shop', params: rma, body: () => note, ownerMode: 'ok', touches: rmaRow },
  {
    // the seller of the shop passes the guard but needs ALL scope inside the service: a dispute against the shop is not decided by the shop
    key: 'POST /admin/rma/:rmaId/resolve-dispute', res: 'shop', owner: admin, params: rma, body: () => ({ decision: 'REFUND_PENDING', note: 'authz probe' }),
    ownerMode: 'reach', touches: rmaRow, prep: rmaTo('DISPUTED'), extraAttackers: (s) => [['sellerA-own-shop', s.owner]],
  },
  {
    key: 'POST /admin/rma/:rmaId/reopen-dispute', res: 'shop', owner: admin, params: rma, body: () => reason, ownerMode: 'reach', touches: rmaRow,
    prep: rmaTo('RETURN_REJECTED'), extraAttackers: (s) => [['sellerA-own-shop', s.owner]],
  },
  { key: 'GET /admin/inventory/slips/:slipId', res: 'shop', params: (s) => ({ slipId: s.slipId }), ownerMode: 'ok' },
  { key: 'POST /admin/inventory/slips/:slipId/approve', res: 'shop', params: (s) => ({ slipId: s.slipId }), ownerMode: 'ok', touches: row('inventory_slips', (s) => s.slipId) },
  { key: 'POST /admin/inventory/slips/:slipId/reject', res: 'shop', params: (s) => ({ slipId: s.slipId }), body: () => ({}), ownerMode: 'ok', touches: row('inventory_slips', (s) => s.slipId) },
  { key: 'POST /admin/orders/:orderId/cancel', res: 'shop', owner: admin, params: ord, body: () => reason, ownerMode: 'ok', touches: orderRow },
  { key: 'GET /admin/payouts/:payoutId', res: 'shop', params: (s) => ({ payoutId: s.sellerPayoutId }), ownerMode: 'ok' },
  // N1 round 2 (money): the shop reconciliation desk. The seller of the shop passes the guard of the read routes but must not decide its own payout
  { key: 'POST /admin/payouts/:payoutId/approve', res: 'shop', owner: admin, params: (s) => ({ payoutId: s.sellerPayoutId }), ownerMode: 'ok', touches: row('seller_payouts', (s) => s.sellerPayoutId), extraAttackers: (s) => [['sellerA-own-shop', s.owner]] },
  { key: 'POST /admin/payouts/:payoutId/reject', res: 'shop', owner: admin, params: (s) => ({ payoutId: s.sellerPayoutId }), body: () => reason, ownerMode: 'ok', touches: row('seller_payouts', (s) => s.sellerPayoutId), extraAttackers: (s) => [['sellerA-own-shop', s.owner]] },
  { key: 'GET /admin/finance/shops/:shopId/fee-periods', res: 'shop', params: (s) => ({ shopId: s.shopId }), ownerMode: 'ok' },
  { key: 'POST /admin/finance/shops/:shopId/fee-periods/:yearMonth/mark-collected', res: 'shop', owner: superAdmin, params: (s) => ({ shopId: s.shopId, yearMonth: '2026-10' }), body: () => note, ownerMode: 'ok', touches: row('platform_fee_period_marks.shop_id', (s) => s.shopId) },
  { key: 'GET /admin/orders/refund-obligations/:id', res: 'shop', owner: admin, params: (s) => ({ id: s.paidOrderId }), ownerMode: 'ok', prep: obligationOn },
  { key: 'PATCH /admin/promotions/:promotionId', res: 'shop', owner: admin, params: (s) => ({ promotionId: s.promotionId }), body: () => ({ name: 'Changed by probe' }), ownerMode: 'reach', touches: row('promotions', (s) => s.promotionId) },
  { key: 'GET /admin/shops/:shopId', res: 'shop', owner: admin, params: (s) => ({ shopId: s.shopId }), ownerMode: 'ok' },
];

export function ownerOf(c: IdorCase, s: SideWorld, w: World): Actor {
  return c.owner ? c.owner(s, w) : c.res === 'buyer' ? s.buyer : s.owner;
}

export function fill(key: string, params: Record<string, string>): { method: string; path: string } {
  const [method, p] = key.split(' ');
  return { method, path: p.replace(/:(\w+)/g, (_, n: string) => params[n] ?? `MISSING-${n}`) };
}

export type { World };
