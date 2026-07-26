import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';

export type WalletPayoutGatewayResult =
  | { success: true; gatewayRef: string }
  | { success: false; error: string };

/**
 * MVP bank gateway for personal wallet withdraw.
 * Default: always succeeds.
 * Force fail: set env `WALLET_PAYOUT_STUB_FAIL=true` → PAY_FAILED + release frozen.
 */
@Injectable()
export class WalletPayoutGatewayStub {
  async transfer(input: {
    payoutId: string;
    amount: string;
    userId: string;
  }): Promise<WalletPayoutGatewayResult> {
    if (process.env.WALLET_PAYOUT_STUB_FAIL === 'true') {
      return {
        success: false,
        error: `Stub forced failure for payout ${input.payoutId}`,
      };
    }
    return {
      success: true,
      gatewayRef: `STUB-WD-${randomUUID().slice(0, 8).toUpperCase()}`,
    };
  }
}
