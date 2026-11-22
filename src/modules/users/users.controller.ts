import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { VerifyEmailChangeDto } from './dto/verify-email-change.dto';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AVATAR_FIELD, AVATAR_MAX_BYTES } from './avatar.constants';
import { ChangePasswordDto } from './dto/change-password.dto';
import { CreateDsarRequestDto } from './dto/create-dsar-request.dto';
import { RequestEmailChangeDto } from './dto/request-email-change.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateRegionDto } from './dto/update-region.dto';
import { DsarService } from './dsar.service';
import { UsersProfileService } from './users-profile.service';

@ApiTags('Users')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('users/me')
export class UsersController {
  constructor(
    private readonly usersProfileService: UsersProfileService,
    private readonly dsar: DsarService,
  ) {}

  @Get()
  @RequirePermissions(Permission.VIEW_PROFILE)
  @ApiOperation({ summary: 'Get current user profile' })
  getMe(@CurrentUser() user: AuthUser) {
    return this.usersProfileService.getProfile(user.id);
  }

  @Patch()
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({ summary: 'Update profile fields (non-email, non-avatar)' })
  updateMe(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.usersProfileService.updateProfile(user.id, dto);
  }

  @Patch('region')
  @Idempotent()
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({
    summary:
      'Choose the region I am in (TW, VN, MY, SG). Audited; existing orders keep their region.',
  })
  updateMyRegion(@CurrentUser() user: AuthUser, @Body() dto: UpdateRegionDto) {
    return this.usersProfileService.updateRegion(user.id, dto.regionCode);
  }

  @Post('avatar')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({
    summary: 'Upload avatar to MinIO (converted to WebP, max 5MB)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [AVATAR_FIELD],
      properties: {
        [AVATAR_FIELD]: {
          type: 'string',
          format: 'binary',
        },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor(AVATAR_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: AVATAR_MAX_BYTES, files: 1 },
    }),
  )
  uploadAvatar(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.usersProfileService.updateAvatar(user.id, file);
  }

  @Post('email/request-otp')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({ summary: 'Request OTP to new email' })
  requestEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: RequestEmailChangeDto,
  ) {
    return this.usersProfileService.requestEmailChange(user.id, dto.newEmail);
  }

  @Post('email/verify-otp')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({ summary: 'Verify OTP and persist new email' })
  verifyEmailChange(
    @CurrentUser() user: AuthUser,
    @Body() dto: VerifyEmailChangeDto,
  ) {
    return this.usersProfileService.verifyEmailChange(
      user.id,
      dto.email,
      dto.otp,
    );
  }

  @Patch('password')
  @RequirePermissions(Permission.EDIT_PROFILE)
  @ApiOperation({ summary: 'Change password' })
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.usersProfileService.changePassword(
      user.id,
      dto.currentPassword,
      dto.newPassword,
    );
  }

  @Post('dsar')
  @ApiOperation({ summary: 'Request deletion and anonymization of my account (buyer)' })
  createDsar(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateDsarRequestDto,
  ) {
    return this.dsar.createBuyerRequest(user.id, dto.note);
  }

  @Post('dsar/seller')
  @ApiOperation({
    summary: 'Request seller account closure — blocked if active orders, open RMAs, pending payouts, or non-zero wallet balance exist',
  })
  createSellerDsar(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateDsarRequestDto,
  ) {
    return this.dsar.createSellerRequest(user.id, dto.note);
  }

  @Get('dsar')
  @ApiOperation({ summary: 'List my data deletion requests' })
  listDsar(@CurrentUser() user: AuthUser) {
    return this.dsar.listForUser(user.id);
  }
}
