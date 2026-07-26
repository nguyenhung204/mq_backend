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
  MEDIA_ASSET_FIELD,
  MEDIA_ASSET_MAX_BYTES,
} from '../marketing.constants';
import {
  CreateMediaFolderDto,
  ListMediaFoldersQueryDto,
  UpdateMediaFolderDto,
} from '../dto/media.dto';
import { MediaService } from './media.service';

@ApiTags('AdminMarketingMedia')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/marketing')
export class AdminMediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Get('folders')
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin list marketing folders' })
  listFolders(@Query() query: ListMediaFoldersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.mediaService.listFolders(pagination);
  }

  @Post('folders')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin create marketing folder' })
  createFolder(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateMediaFolderDto,
  ) {
    return this.mediaService.createFolder(actor.id, dto);
  }

  @Patch('folders/:folderId')
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin update marketing folder' })
  updateFolder(
    @CurrentUser() actor: AuthUser,
    @Param('folderId', ParseUUIDPipe) folderId: string,
    @Body() dto: UpdateMediaFolderDto,
  ) {
    return this.mediaService.updateFolder(actor.id, folderId, dto);
  }

  @Get('folders/:folderId')
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin get marketing folder + assets' })
  getFolder(@Param('folderId', ParseUUIDPipe) folderId: string) {
    return this.mediaService.getFolder(folderId);
  }

  @Post('folders/:folderId/assets')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Admin upload asset into folder' })
  @UseInterceptors(
    FileInterceptor(MEDIA_ASSET_FIELD, {
      storage: memoryStorage(),
      limits: { fileSize: MEDIA_ASSET_MAX_BYTES },
    }),
  )
  uploadAsset(
    @CurrentUser() actor: AuthUser,
    @Param('folderId', ParseUUIDPipe) folderId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.mediaService.uploadAsset(actor.id, folderId, file);
  }

  @Delete('assets/:assetId')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.MANAGE_CONTENT)
  @ApiOperation({ summary: 'Admin delete marketing asset' })
  deleteAsset(
    @CurrentUser() actor: AuthUser,
    @Param('assetId', ParseUUIDPipe) assetId: string,
  ) {
    return this.mediaService.deleteAsset(actor.id, assetId);
  }
}
