import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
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
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import {
  PRODUCT_IMAGE_FIELD,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_COUNT,
} from './product-image.constants';
import { ProductsService } from './products.service';

@ApiTags('Product')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.CREATE_PRODUCT)
  @ApiOperation({ summary: 'Create product (SELLER) — status PENDING' })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductDto) {
    return this.productsService.create(user.id, user.roles, dto);
  }

  @Post('images')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.CREATE_PRODUCT)
  @ApiOperation({
    summary:
      'Upload product images to MinIO (WebP, max 5MB each, up to 10 files)',
  })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: [PRODUCT_IMAGE_FIELD],
      properties: {
        [PRODUCT_IMAGE_FIELD]: {
          type: 'array',
          items: { type: 'string', format: 'binary' },
          maxItems: PRODUCT_IMAGE_MAX_COUNT,
        },
      },
    },
  })
  @UseInterceptors(
    FilesInterceptor(PRODUCT_IMAGE_FIELD, PRODUCT_IMAGE_MAX_COUNT, {
      storage: memoryStorage(),
      limits: {
        fileSize: PRODUCT_IMAGE_MAX_BYTES,
        files: PRODUCT_IMAGE_MAX_COUNT,
      },
    }),
  )
  uploadImages(
    @CurrentUser() user: AuthUser,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.productsService.uploadImages(user.id, user.roles, files);
  }

  @Get()
  @RequirePermissions(Permission.VIEW_PROD_BKG)
  @ApiOperation({ summary: 'List own shop products (SELLER)' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListProductsQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.productsService.listOwn(user.id, user.roles, {
      status: query.status,
      ...pagination,
    });
  }

  @Get(':productId')
  @RequirePermissions(Permission.VIEW_PROD_BKG)
  @ApiOperation({ summary: 'Get own product detail (SELLER)' })
  getById(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.productsService.getOwn(user.id, user.roles, productId);
  }

  @Patch(':productId')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({
    summary:
      'Update product (SELLER) — may trigger PENDING if REJECTED+sensitive',
  })
  update(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UpdateProductDto,
  ) {
    return this.productsService.update(user.id, user.roles, productId, dto);
  }

  @Post(':productId/hide')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({ summary: 'Seller hide product → HIDDEN' })
  hide(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.productsService.hide(user.id, user.roles, productId);
  }

  @Post(':productId/unhide')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({
    summary: 'Seller unhide product → PENDING (back to admin review queue)',
  })
  unhide(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
  ) {
    return this.productsService.unhide(user.id, user.roles, productId);
  }
}
