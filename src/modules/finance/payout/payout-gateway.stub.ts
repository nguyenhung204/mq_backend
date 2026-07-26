import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';

export interface StubTransferResult {
  success: true;
  gatewayRef: string;
}

/** MVP stub — pretends bank transfer succeeded. */
@Injectable()
export class PayoutGatewayStub {
  async transfer(_input: {
    shopId: string;
    netAmount: string;
    currency: string;
    payoutId: string;
  }): Promise<StubTransferResult> {
    return {
      success: true,
      gatewayRef: `STUB-${randomUUID().slice(0, 8).toUpperCase()}`,
    };
  }
}
