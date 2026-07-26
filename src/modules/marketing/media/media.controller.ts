import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Permission } from '../../../common/constants/permissions';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { ListMediaFoldersQueryDto } from '../dto/media.dto';
import { MediaService } from './media.service';

@ApiTags('MarketingMedia')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('marketing/folders')
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Get()
  @RequirePermissions(Permission.VIEW_MKT_MAT)
  @ApiOperation({ summary: 'List marketing media folders' })
  list(@Query() query: ListMediaFoldersQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.mediaService.listFolders(pagination);
  }

  @Get(':folderId')
  @RequirePermissions(Permission.VIEW_MKT_MAT)
  @ApiOperation({ summary: 'Get marketing folder + assets' })
  get(@Param('folderId', ParseUUIDPipe) folderId: string) {
    return this.mediaService.getFolder(folderId);
  }

  @Get(':folderId/download')
  @RequirePermissions(Permission.VIEW_MKT_MAT)
  @ApiOperation({ summary: 'Download folder assets as ZIP' })
  async download(
    @Param('folderId', ParseUUIDPipe) folderId: string,
    @Res() res: Response,
  ) {
    const { folderName, stream } =
      await this.mediaService.buildFolderZip(folderId);
    const safe = folderName.replace(/[^\w\-]+/g, '_').slice(0, 80) || 'media';
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${safe}.zip"`,
    );
    stream.pipe(res);
  }
}
