import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { RbacModule } from '../../common/rbac/rbac.module';
import { MailModule } from '../../infra/mail/mail.module';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { AdminWalletPayoutsController } from './admin-wallet-payouts.controller';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletNotifyService } from './wallet-notify.service';
import { WalletPayoutService } from './wallet-payout.service';
import { WalletController } from './wallet.controller';
import { WalletService } from './wallet.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Wallet, WalletTransaction, PayoutRequest]),
    UsersModule,
    forwardRef(() => AuthModule),
    MailModule,
    NotificationsModule,
    RbacModule,
  ],
  controllers: [WalletController, AdminWalletPayoutsController],
  providers: [
    WalletLedgerService,
    WalletService,
    WalletPayoutService,
    WalletNotifyService,
  ],
  exports: [
    WalletLedgerService,
    WalletService,
    WalletPayoutService,
    WalletNotifyService,
  ],
})
export class WalletModule {}
