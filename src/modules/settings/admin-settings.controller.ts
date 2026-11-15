import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UpdateSettingDto } from './dto/update-setting.dto';
import { SettingsService } from './settings.service';

/**
 * Read: CONFIG_SYS (ADMIN with APPROVE scope may read, SUPER_ADMIN).
 * Write: CONFIG_SYS without @ApprovalAction, so only ALL scope (SUPER_ADMIN)
 * can write (an APPROVE-scope role is refused on a mutating route).
 */
@ApiTags('AdminSettings')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/settings')
export class AdminSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({ summary: 'List system settings with value, default, bounds and description' })
  async list() {
    return { message: 'OK', data: { items: await this.settings.list() } };
  }

  @Get(':key/history')
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({ summary: 'Append-only change history of one setting (newest first)' })
  async history(@Param('key') key: string, @Query('limit') limit?: string) {
    return {
      message: 'OK',
      data: { items: await this.settings.history(key, limit ? Number(limit) : 50) },
    };
  }

  @Put(':key')
  @RequirePermissions(Permission.CONFIG_SYS)
  @ApiOperation({
    summary: 'Change one setting (SUPER_ADMIN). Needs a reason; audited, history row written.',
  })
  async update(
    @CurrentUser() actor: AuthUser,
    @Param('key') key: string,
    @Body() dto: UpdateSettingDto,
  ) {
    const { setting, changed } = await this.settings.set(actor, key, dto.value, dto.reason);
    return { message: changed ? 'Setting updated' : 'Setting unchanged', data: { ...setting, changed } };
  }
}
