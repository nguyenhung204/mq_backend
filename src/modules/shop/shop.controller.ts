import { Body, Controller, Get, Post, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermissions } from '../auth/guards/jwt-auth.guard';
import { ShopApplyDto } from './dto/shop-apply.dto';
import { ShopService } from './shop.service';
import { badRequest } from '../../common/errors/http.exceptions';

@ApiTags('Shops')
@ApiBearerAuth()
@Controller('shops')
export class ShopController {
  constructor(private readonly shops: ShopService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get current user shop' })
  me(@Req() req: { user: { sub: string } }) {
    return this.shops.getMine(req.user.sub);
  }

  @Post('apply')
  @RequirePermissions('shops:apply')
  @UseInterceptors(FileInterceptor('document'))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Apply or resubmit shop application' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['name', 'taxId', 'countryCode', 'document'],
      properties: {
        name: { type: 'string' },
        taxId: { type: 'string' },
        countryCode: { type: 'string' },
        document: { type: 'string', format: 'binary' },
      },
    },
  })
  apply(
    @Req() req: { user: { sub: string } },
    @Body() dto: ShopApplyDto,
    @UploadedFile() file?: { originalname: string; mimetype: string; buffer: Buffer },
  ) {
    if (!file?.buffer?.length) {
      throw badRequest('DOCUMENT_REQUIRED', 'Supporting document is required');
    }
    return this.shops.apply({
      ownerId: req.user.sub,
      name: dto.name,
      taxId: dto.taxId,
      countryCode: dto.countryCode,
      document: {
        filename: file.originalname || 'document',
        mime: file.mimetype || dto.documentMime || 'application/octet-stream',
        buffer: file.buffer,
      },
    });
  }
}
