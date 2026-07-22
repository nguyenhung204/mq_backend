import {
  Body,
  Controller,
  Delete,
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
import { AddProductVariantDto } from './dto/add-product-variant.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { RemoveProductImagesDto } from './dto/remove-product-images.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { UpdateProductVariantDto } from './dto/update-product-variant.dto';
import { ProductGalleryService } from './product-gallery.service';
import {
  PRODUCT_IMAGE_FIELD,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_COUNT,
} from './product-image.constants';
import { ProductVariantService } from './product-variant.service';
import { ProductsService } from './products.service';

@ApiTags('Product')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('products')
export class ProductsController {
  constructor(
    private readonly productsService: ProductsService,
    private readonly productVariantService: ProductVariantService,
    private readonly productGalleryService: ProductGalleryService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.CREATE_PRODUCT)
  @ApiOperation({
    summary:
      'Create product + variants (SELLER) — images via multipart after create',
  })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProductDto) {
    return this.productsService.create(user.id, user.roles, dto);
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
  @ApiOperation({ summary: 'Get own product detail with variants (SELLER)' })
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
      'Update product metadata (SELLER) — images via multipart endpoints',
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

  @Post(':productId/variants')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({ summary: 'Add a variant SKU to an existing product' })
  addVariant(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: AddProductVariantDto,
  ) {
    return this.productVariantService.add(user.id, user.roles, productId, dto);
  }

  @Patch(':productId/variants/:variantId')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({ summary: 'Update variant selling price and/or options' })
  updateVariant(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: UpdateProductVariantDto,
  ) {
    return this.productVariantService.update(
      user.id,
      user.roles,
      productId,
      variantId,
      dto,
    );
  }

  @Post(':productId/images')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({
    summary:
      'Upload product gallery images (avatar-style multipart → WebP → MinIO)',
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
  uploadProductImages(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.productGalleryService.uploadProductImages(
      user.id,
      user.roles,
      productId,
      files,
    );
  }

  @Delete(':productId/images')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({ summary: 'Remove product gallery images by URL' })
  removeProductImages(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: RemoveProductImagesDto,
  ) {
    return this.productGalleryService.removeProductImages(
      user.id,
      user.roles,
      productId,
      dto.urls,
    );
  }

  @Post(':productId/variants/:variantId/images')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({
    summary: 'Upload variant images (avatar-style multipart)',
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
  uploadVariantImages(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @UploadedFiles() files: Express.Multer.File[],
  ) {
    return this.productGalleryService.uploadVariantImages(
      user.id,
      user.roles,
      productId,
      variantId,
      files,
    );
  }

  @Delete(':productId/variants/:variantId/images')
  @RequirePermissions(Permission.EDIT_PRODUCT)
  @ApiOperation({ summary: 'Remove variant images by URL' })
  removeVariantImages(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Param('variantId', ParseUUIDPipe) variantId: string,
    @Body() dto: RemoveProductImagesDto,
  ) {
    return this.productGalleryService.removeVariantImages(
      user.id,
      user.roles,
      productId,
      variantId,
      dto.urls,
    );
  }
}
