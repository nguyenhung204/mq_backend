export enum PromotionType {
  /** Percent off order/items (0–100). */
  PERCENT = 'PERCENT',
  /** Fixed amount off. */
  FIXED = 'FIXED',
  /** Waive shipping fee. */
  FREE_SHIP = 'FREE_SHIP',
  /** Code-redeemed promo; requires `code`, discountValue = fixed amount off. */
  VOUCHER = 'VOUCHER',
}
