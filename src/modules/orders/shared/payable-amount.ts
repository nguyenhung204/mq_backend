import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { Order } from '../entities/order.entity';

export type PayableAmount = {
  /** Amount the buyer must actually pay, in `payableCurrency` (2 dp). */
  payableAmount: number;
  payableCurrency: string;
  /** Rate locked at order creation (1 TWD = x payableCurrency); null when no snapshot exists. */
  fxRateLocked: number | null;
};

type PayableSource = Pick<
  Order,
  'total' | 'currency' | 'displayCurrency' | 'displayTotal' | 'fxRate'
>;

/**
 * R4: the buyer pays `displayTotal` in the display currency chosen at checkout,
 * converted with the FX snapshot stored on the order (it never moves with later
 * rate changes). The TWD `total` stays the internal ledger amount. Orders that
 * pre-date the snapshot (no display currency/total) are payable in their own
 * currency.
 */
export function resolvePayable(order: PayableSource): PayableAmount {
  if (order.displayCurrency && order.displayTotal != null) {
    return {
      payableAmount: Number(order.displayTotal),
      payableCurrency: order.displayCurrency,
      fxRateLocked: order.fxRate != null ? Number(order.fxRate) : null,
    };
  }
  return {
    payableAmount: Number(order.total),
    payableCurrency: order.currency || ORDER_CURRENCY_TWD,
    fxRateLocked: null,
  };
}

/** "123.45 USD": text for notifications/emails shown to people paying or receiving the payment. */
export function formatPayable(order: PayableSource): string {
  const p = resolvePayable(order);
  return `${p.payableAmount.toFixed(2)} ${p.payableCurrency}`;
}
