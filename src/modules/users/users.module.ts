import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuthModule } from '../auth/auth.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Shop } from '../shops/entities/shop.entity';
import { AdminStaffController } from './admin-staff.controller';
import { AdminStaffService } from './admin-staff.service';
import { AdminUsersController } from './admin-users.controller';
import { AdminUsersService } from './admin-users.service';
import { AvatarImageService } from './avatar-image.service';
import { User } from './entities/user.entity';
import { PlatformStaffController } from './platform-staff.controller';
import { PlatformStaffService } from './platform-staff.service';
import { UsersController } from './users.controller';
import { UsersProfileService } from './users-profile.service';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Shop]),
    forwardRef(() => AuthModule),
    NotificationsModule,
  ],
  controllers: [
    UsersController,
    AdminUsersController,
    AdminStaffController,
    PlatformStaffController,
  ],
  providers: [
    UsersRepository,
    UsersService,
    UsersProfileService,
    AdminUsersService,
    AdminStaffService,
    PlatformStaffService,
    AvatarImageService,
  ],
  exports: [UsersService, UsersRepository],
})
export class UsersModule {}
