import { Module } from '@nestjs/common';
import { RbacModule } from '../../common/rbac/rbac.module';
import { AuthModule } from '../auth/auth.module';
import { SettingsModule } from '../settings/settings.module';
import { AdminSubAccountsController } from './admin-sub-accounts.controller';
import { SubAccountsCoreModule } from './sub-accounts-core.module';
import { SubAccountsController } from './sub-accounts.controller';
import { SubAccountsService } from './sub-accounts.service';

/** C4: the HTTP side (owner routes, admin routes, invites). It needs AuthService to e-mail the password-setup code. */
@Module({
  imports: [SubAccountsCoreModule, AuthModule, SettingsModule, RbacModule],
  controllers: [SubAccountsController, AdminSubAccountsController],
  providers: [SubAccountsService],
})
export class SubAccountsModule {}
