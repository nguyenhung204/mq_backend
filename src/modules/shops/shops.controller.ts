import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { ShopApplyDto } from './dto/shop-apply.dto';
import {
  SHOP_DOCUMENT_FIELD,
  SHOP_DOCUMENT_MAX_BYTES,
} from './shop.constants';
import { ShopsService } from './shops.service';

@ApiTags('Shop')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard)
@Controller('shops')
export class ShopsController {
  constructor(private readonly shopsService: ShopsService) {}

  @Post('apply')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Submit or resubmit shop application (BUYER)' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'taxId', 'countryCode', SHOP_DOCUMENT_FIELD],
      properties: {
        name: { type: 'string', minLength: 2, maxLength: 100 },
        taxId: { type: 'string', pattern: '^[0-9]{1,15}$' },
        countryCode: { type: 'string', example: 'VN' },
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
}
