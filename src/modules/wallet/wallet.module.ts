import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../../infra/mail/mail.module';
import { FxModule } from '../fx/fx.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { MlmModule } from '../mlm/mlm.module';
import { FinanceModule } from '../finance/finance.module';
import { AdminWalletController } from './admin-wallet.controller';
import { AdminWalletPayoutsController } from './admin-wallet-payouts.controller';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletAdjustService } from './wallet-adjust.service';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { WalletPayoutGatewayStub } from './wallet-payout-gateway.stub';
import { WalletPayoutService } from './wallet-payout.service';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';
import { WithdrawPolicy } from './withdraw-policy';
import { RegionsModule } from '../regions/regions.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([Wallet, WalletTransaction, PayoutRequest]),
    UsersModule,
    forwardRef(() => AuthModule),
    forwardRef(() => MlmModule),
    MailModule,
    NotificationsModule,
    RbacModule,
    FxModule,
    RegionsModule,
    SettingsModule,
    forwardRef(() => FinanceModule),
  ],
  controllers: [
    WalletController,
    AdminWalletPayoutsController,
    AdminWalletController,
  ],
  providers: [
    WalletLedgerService,
    WalletService,
    WalletPayoutService,
    WithdrawPolicy,
    WalletNotifyService,
    WalletPayoutGatewayStub,
    WalletAdjustService,
  ],
  exports: [
    WalletLedgerService,
    WalletService,
    WalletPayoutService,
    WalletNotifyService,
    WalletAdjustService,
  ],
})
export class WalletModule {}
