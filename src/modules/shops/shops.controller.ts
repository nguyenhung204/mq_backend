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
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ShopApplyDto } from './dto/shop-apply.dto';
import { UpdateBankInfoDto } from './dto/update-bank-info.dto';
import { UpdatePaymentQrDto } from './dto/update-payment-qr.dto';
import {
  SHOP_BANNER_FIELD,
  SHOP_BRANDING_MAX_BYTES,
  SHOP_DOCUMENT_FIELD,
  SHOP_DOCUMENT_MAX_BYTES,
  SHOP_LOGO_FIELD,
  SHOP_QR_FIELD,
} from './shop.constants';
import { ShopsService } from './shops.service';

@ApiTags('Shop')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('shops')
export class ShopsController {
  constructor(private readonly shopsService: ShopsService) {}

  @Post('apply')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.UPGRADE_SELLER)
  @ApiOperation({ summary: 'Submit or resubmit shop application (BUYER)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [
        'name',
        'taxId',
        'countryCode',
        'bankName',
        'accountNumber',
        'accountName',
        SHOP_DOCUMENT_FIELD,
      ],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100 },
        taxId: { type: 'string', pattern: '^[0-9]{1,15}$' },
        countryCode: { type: 'string', example: 'VN' },
        bankName: { type: 'string', minLength: 2, maxLength: 100 },
        accountNumber: { type: 'string', minLength: 5, maxLength: 30 },
        accountName: { type: 'string', minLength: 2, maxLength: 100 },
        qrUrl: { type: 'string', nullable: true },
        [SHOP_DOCUMENT_FIELD]: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor(SHOP_DOCUMENT_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: SHOP_DOCUMENT_MAX_BYTES, files: 1 },
    }),
  )
  apply(
    @CurrentUser() user: AuthUser,
    @Body() dto: ShopApplyDto,
    @UploadedFile() document: Express.Multer.File,
  ) {
    return this.shopsService.apply(user.id, user.roles, dto, document);
  }

  @Get('me')
  @ApiOperation({ summary: "Get current user's shop (any status)" })
  getMyShop(@CurrentUser() user: AuthUser) {
    return this.shopsService.getMyShop(user.id);
  }

  @Patch('me/bank-info')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_SHOP)
  @ApiOperation({
    summary: 'Update shop bank info for off-platform payouts / buyer transfers',
  })
  updateBankInfo(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateBankInfoDto,
  ) {
    return this.shopsService.updateBankInfo(user.id, user.roles, dto);
  }

  @Post('me/qr')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_SHOP)
  @ApiOperation({
    summary:
      'Upload payment QR image (SELLER, approved shop) — MinIO lossless WebP, max 5MB',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [SHOP_QR_FIELD, 'pin'],
      properties: {
        [SHOP_QR_FIELD]: { type: 'string', format: 'binary' },
        pin: { type: 'string', description: 'Wallet PIN (6 digits)' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor(SHOP_QR_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: SHOP_BRANDING_MAX_BYTES, files: 1 },
    }),
  )
  updatePaymentQr(
    @CurrentUser() user: AuthUser,
    @UploadedFile() qr: Express.Multer.File,
    @Body() dto: UpdatePaymentQrDto,
  ) {
    return this.shopsService.updatePaymentQr(user.id, user.roles, qr, dto.pin);
  }

  @Post('me/logo')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_SHOP)
  @ApiOperation({
    summary:
      'Upload shop logo (SELLER, approved shop) — MinIO WebP square, max 5MB',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [SHOP_LOGO_FIELD],
      properties: {
        [SHOP_LOGO_FIELD]: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor(SHOP_LOGO_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: SHOP_BRANDING_MAX_BYTES, files: 1 },
    }),
  )
  updateLogo(
    @CurrentUser() user: AuthUser,
    @UploadedFile() logo: Express.Multer.File,
  ) {
    return this.shopsService.updateLogo(user.id, user.roles, logo);
  }

  @Post('me/banner')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_SHOP)
  @ApiOperation({
    summary:
      'Upload shop banner (SELLER, approved shop) — MinIO WebP 1600×400, max 5MB',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [SHOP_BANNER_FIELD],
      properties: {
        [SHOP_BANNER_FIELD]: { type: 'string', format: 'binary' },
      },
    },
  })
  @UseInterceptors(
    FileInterceptor(SHOP_BANNER_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: SHOP_BRANDING_MAX_BYTES, files: 1 },
    }),
  )
  updateBanner(
    @CurrentUser() user: AuthUser,
    @UploadedFile() banner: Express.Multer.File,
  ) {
    return this.shopsService.updateBanner(user.id, user.roles, banner);
  }
}
