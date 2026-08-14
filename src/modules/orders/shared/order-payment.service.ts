import { Injectable } from '@nestjs/common';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';

export interface PaymentStubResult {
  status: OrderStatus;
  paidAt: Date | null;
}

/**
 * Payment gateway stub.
 * OFF_PLATFORM (preferred) and legacy COD → PENDING until seller confirms proof.
 * MOCK → PAID immediately (dev/test).
 */
@Injectable()
export class OrderPaymentService {
  resolveInitialStatus(method: PaymentMethod): PaymentStubResult {
    if (method === PaymentMethod.MOCK) {
      return { status: OrderStatus.PAID, paidAt: new Date() };
    }
    // OFF_PLATFORM | COD
    return { status: OrderStatus.PENDING, paidAt: null };
  }
}
