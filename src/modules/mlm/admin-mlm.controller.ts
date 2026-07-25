import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { MlmRankConfigService } from './mlm-rank-config.service';

class SetRankDto {
  @ApiProperty({ minimum: 1, maximum: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10)
  rank: number;
}

@ApiTags('AdminMLM')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/mlm')
export class AdminMlmController {
  constructor(private readonly ranks: MlmRankConfigService) {}

  @Get('ranks')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'List MLM rank configs' })
  async listRanks() {
    const data = await this.ranks.list();
    return { message: 'OK', data };
  }

  @Patch('users/:userId/rank')
  @RequirePermissions(Permission.CONFIG_MLM)
  @ApiOperation({ summary: 'Manually set user MLM rank (MVP)' })
  async setRank(
    @CurrentUser() actor: AuthUser,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: SetRankDto,
  ) {
    const data = await this.ranks.setUserRank(userId, dto.rank, actor);
    return { message: 'Rank updated', data };
  }
}
