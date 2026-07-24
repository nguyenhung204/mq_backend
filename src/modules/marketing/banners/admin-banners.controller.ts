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
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiConsumes,
  ApiCookieAuth,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import {
  BANNER_IMAGE_FIELD,
  BANNER_IMAGE_MAX_BYTES,
} from '../marketing.constants';
import {
  CreateBannerDto,
  ListBannersQueryDto,
  UpdateBannerDto,
} from '../dto/banner.dto';
import { BannersService } from './banners.service';

@ApiTags('AdminBanners')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/banners')
export class AdminBannersController {
  constructor(private readonly bannersService: BannersService) {}

  @Get()
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin list banners' })
  list(@Query() query: ListBannersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.bannersService.listAdmin({
      ...pagination,
      lang: query.lang,
    });
  }

  @Get(':bannerId')
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin get banner' })
  get(@Param('bannerId', ParseUUIDPipe) bannerId: string) {
    return this.bannersService.getAdmin(bannerId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Create banner (upload image + metadata)' })
  @UseInterceptors(
    FileInterceptor(BANNER_IMAGE_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: BANNER_IMAGE_MAX_BYTES },
    }),
  )
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateBannerDto,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.bannersService.create(actor.id, dto, file);
  }

  @Patch(':bannerId')
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Update banner; image optional' })
  @UseInterceptors(
    FileInterceptor(BANNER_IMAGE_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: BANNER_IMAGE_MAX_BYTES },
    }),
  )
  update(
    @CurrentUser() actor: AuthUser,
    @Param('bannerId', ParseUUIDPipe) bannerId: string,
    @Body() dto: UpdateBannerDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.bannersService.update(actor.id, bannerId, dto, file);
  }

  @Delete(':bannerId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Delete banner and invalidate cache' })
  remove(
    @CurrentUser() actor: AuthUser,
    @Param('bannerId', ParseUUIDPipe) bannerId: string,
  ) {
    return this.bannersService.remove(actor.id, bannerId);
  }
}
