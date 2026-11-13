import 'reflect-metadata';
import { IDEMPOTENT_KEY } from '../../common/decorators/idempotent.decorator';
import { AdminWalletController } from './admin-wallet.controller';

describe('AdminWalletController (M13)', () => {
  it('POST /admin/wallet/adjust requires an Idempotency-Key (replay-safe)', () => {
    expect(
      Reflect.getMetadata(IDEMPOTENT_KEY, AdminWalletController.prototype.adjust),
    ).toBe(true);
  });
});
