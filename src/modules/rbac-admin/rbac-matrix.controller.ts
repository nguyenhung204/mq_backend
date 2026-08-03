import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SuperAdminGuard } from '../../common/guards/super-admin.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { UpsertRbacMatrixOverridesDto } from './dto/rbac-matrix.dto';
import { RbacMatrixService } from './rbac-matrix.service';

@ApiTags('RbacAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard, SuperAdminGuard)
@RequirePermissions(Permission.CONFIG_SYS)
@Controller('admin/rbac')
export class RbacMatrixController {
  constructor(private readonly matrix: RbacMatrixService) {}

  @Get('matrix')
  @ApiOperation({
    summary: 'Get full RBAC role × permission matrix (defaults + overrides)',
  })
  getMatrix() {
    return this.matrix.getMatrix();
  }

  @Get('matrix/overrides')
  @ApiOperation({ summary: 'List active RBAC permission overrides' })
  listOverrides() {
    return this.matrix.listOverrides();
  }

  @Put('matrix/overrides')
  @ApiOperation({
    summary: 'Upsert or clear RBAC permission override cells',
  })
  upsertOverrides(
    @CurrentUser() actor: AuthUser,
    @Body() dto: UpsertRbacMatrixOverridesDto,
  ) {
    return this.matrix.upsertOverrides(actor.id, dto);
  }

  @Post('matrix/reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reset RBAC matrix to compile-time defaults (delete all overrides)',
  })
  reset(@CurrentUser() actor: AuthUser) {
    return this.matrix.resetAll(actor.id);
  }
}
