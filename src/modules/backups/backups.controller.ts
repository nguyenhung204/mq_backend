import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Response } from 'express';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SuperAdminGuard } from '../../common/guards/super-admin.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { BackupsService } from './backups.service';
import { CreateBackupDto } from './dto/create-backup.dto';

@ApiTags('BackupsAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, SuperAdminGuard)
@RequirePermissions(Permission.BACKUP_RESTORE)
@Controller('admin/backups')
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Idempotent()
  @ApiOperation({ summary: 'Queue a full database backup' })
  create(@CurrentUser() actor: AuthUser, @Body() body: CreateBackupDto) {
    return this.backups.create(actor.id, body);
  }

  @Get()
  @ApiOperation({ summary: 'List database backups' })
  list() {
    return this.backups.list();
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a database backup' })
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.backups.get(id);
  }

  @Get(':id/download')
  @ApiOperation({ summary: 'Download a completed database backup' })
  async download(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() response: Response,
  ): Promise<void> {
    const { backup, stream } = await this.backups.getDownload(actor.id, id);
    response.setHeader('Content-Type', 'application/zip');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${backup.fileName ?? `backup-${backup.id}.zip`}"`,
    );
    if (backup.fileSize) {
      response.setHeader('Content-Length', backup.fileSize);
    }
    stream.pipe(response);
  }
}
