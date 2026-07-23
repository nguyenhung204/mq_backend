import { Injectable } from '@nestjs/common';
import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';

export interface PaymentStubResult {
  status: OrderStatus;
  paidAt: Date | null;
}

/** Payment gateway stub — COD stays PENDING; MOCK marks PAID. */
@Injectable()
export class OrderPaymentService {
  resolveInitialStatus(method: PaymentMethod): PaymentStubResult {
    if (method === PaymentMethod.MOCK) {
      return { status: OrderStatus.PAID, paidAt: new Date() };
    }
    return { status: OrderStatus.PENDING, paidAt: null };
  }
}
