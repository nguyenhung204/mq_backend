import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';

export type WalletPayoutGatewayResult =
  | { success: true; gatewayRef: string }
  | { success: false; error: string };

/**
 * Unit contract (explicit, M6): the wallet holds points (PTS) and the bank moves
 * fiat. `amountPts` is what is frozen/debited in the wallet (reference only);
 * `fiatAmountTwd` is the TWD amount the bank must transfer, fixed at request
 * time (payout_requests.fiat_amount). A real gateway MUST send `fiatAmountTwd`
 * and use `payoutId` as its idempotency key so a retried call never pays twice.
 */
export interface WalletPayoutTransferInput {
  payoutId: string;
  userId: string;
  amountPts: string;
  fiatAmountTwd: string;
}

/**
 * MVP bank gateway for personal wallet withdraw.
 * Default: always succeeds.
 * Force fail: set env `WALLET_PAYOUT_STUB_FAIL=true` → PAY_FAILED + release frozen.
 */
@Injectable()
export class WalletPayoutGatewayStub {
  async transfer(
    input: WalletPayoutTransferInput,
  ): Promise<WalletPayoutGatewayResult> {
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
