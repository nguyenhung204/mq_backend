import { ORDER_CURRENCY_TWD } from '../../../common/constants/order.constants';
import { Order } from '../entities/order.entity';
import { wholeText } from '../../../common/money/money.util';
import { truncWholeProduct } from '../../commission/money-alloc';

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

/** "123 USD": text for notifications/emails shown to people paying or receiving the payment. */
export function formatPayable(order: PayableSource): string {
  const p = resolvePayable(order);
  return `${wholeText(p.payableAmount)} ${p.payableCurrency}`;
}

/**
 * C1-4: the refund amount as the BUYER sees it, in the order's display currency
 * at the order's locked fx snapshot (never today's rate). The stored refund
 * (`rma_requests.refund_amount`) stays TWD. A refund equal to the whole order
 * total is the stored `displayTotal`, so a full refund shows exactly what the
 * buyer paid; a partial one is `refund TWD x locked fx_rate` cut to a whole number.
 * Without a snapshot (legacy order) the text falls back to TWD.
 */
export function formatRefundAmount(
  order: PayableSource,
  refundTwd: string | number | null | undefined,
): string {
  const twd = refundTwd == null || refundTwd === '' ? order.total : refundTwd;
  const twdCurrency = order.currency || ORDER_CURRENCY_TWD;
  const twdText = `${wholeText(Number(twd))} ${twdCurrency}`;
  if (
    !order.displayCurrency ||
    order.displayTotal == null ||
    order.fxRate == null ||
    !(Number(order.fxRate) > 0)
  ) {
    return twdText;
  }
  const refundCents = Math.round(Number(twd) * 100);
  const totalCents = Math.round(Number(order.total) * 100);
  const shown =
    refundCents === totalCents
      ? Number(order.displayTotal)
      : truncWholeProduct(Number(twd), Number(order.fxRate));
  return `${wholeText(shown)} ${order.displayCurrency}`;
}

/** For staff who transfer the money: the order-currency figure plus the stored TWD one ("3 USD = 105 TWD") when they differ. */
export function formatRefundAmountWithTwd(
  order: PayableSource,
  refundTwd: string | number | null | undefined,
): string {
  const twd = refundTwd == null || refundTwd === '' ? order.total : refundTwd;
  const twdText = `${wholeText(Number(twd))} ${order.currency || ORDER_CURRENCY_TWD}`;
  const shown = formatRefundAmount(order, refundTwd);
  return shown === twdText ? shown : `${shown} = ${twdText}`;
}
