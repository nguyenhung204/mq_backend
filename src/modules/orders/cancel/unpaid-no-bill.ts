import { OrderStatus } from '../../../common/constants/order-status';
import { ORDER_UNPAID_NO_BILL_EXPIRE_HOURS } from '../../../common/constants/order.constants';

/** Instant after which createdAt is overdue (elapsed 72h). */
export function unpaidNoBillCutoffAt(now = new Date()): Date {
  return new Date(
    now.getTime() - ORDER_UNPAID_NO_BILL_EXPIRE_HOURS * 3600_000,
  );
}

export function unpaidNoBillDueAt(createdAt: Date): Date {
  return new Date(
    createdAt.getTime() + ORDER_UNPAID_NO_BILL_EXPIRE_HOURS * 3600_000,
  );
}

export function isAwaitingUnpaidProof(order: {
  status: string;
  paymentProofUrl?: string | null;
  paymentFirstProofAt?: Date | string | null;
  paymentProofPurgedAt?: Date | string | null;
  manualCompletedAt?: Date | string | null;
}): boolean {
  return (
    order.status === (OrderStatus.PENDING as string) &&
    !order.paymentProofUrl &&
    !order.paymentFirstProofAt &&
    !order.paymentProofPurgedAt &&
    !order.manualCompletedAt
  );
}
