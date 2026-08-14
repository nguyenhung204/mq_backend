import { OrderStatus } from '../../../common/constants/order-status';
import { PaymentMethod } from '../../../common/constants/payment-method';
import { OrderPaymentService } from './order-payment.service';

describe('OrderPaymentService', () => {
  const service = new OrderPaymentService();

  it('MOCK → PAID with paidAt', () => {
    const result = service.resolveInitialStatus(PaymentMethod.MOCK);
    expect(result.status).toBe(OrderStatus.PAID);
    expect(result.paidAt).toBeInstanceOf(Date);
  });

  it('OFF_PLATFORM → PENDING', () => {
    const result = service.resolveInitialStatus(PaymentMethod.OFF_PLATFORM);
    expect(result.status).toBe(OrderStatus.PENDING);
    expect(result.paidAt).toBeNull();
  });

  it('COD (legacy) → PENDING', () => {
    const result = service.resolveInitialStatus(PaymentMethod.COD);
    expect(result.status).toBe(OrderStatus.PENDING);
    expect(result.paidAt).toBeNull();
  });
});
