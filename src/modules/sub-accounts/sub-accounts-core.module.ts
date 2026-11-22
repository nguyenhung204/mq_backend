import { Module, forwardRef } from '@nestjs/common';
import { MlmModule } from '../mlm/mlm.module';
import { RegionsModule } from '../regions/regions.module';
import { SettingsModule } from '../settings/settings.module';
import { WalletModule } from '../wallet/wallet.module';
import { SubAccountClaimExpiryJob } from './sub-account-claim-expiry.job';
import { SubAccountsCoreService } from './sub-accounts-core.service';

/**
 * C4: the one creation transaction. Kept apart from SubAccountsModule so AuthModule (invite registration) can import it
 * without a module cycle (this module never imports AuthModule).
 */
@Module({
  imports: [MlmModule, forwardRef(() => WalletModule), RegionsModule, SettingsModule],
  providers: [SubAccountsCoreService, SubAccountClaimExpiryJob],
  exports: [SubAccountsCoreService],
})
export class SubAccountsCoreModule {}
