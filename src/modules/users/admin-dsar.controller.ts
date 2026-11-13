import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { ApprovalAction } from '../../common/decorators/approval-action.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { SuperAdminGuard } from '../../common/guards/super-admin.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateAdminDsarRequestDto } from './dto/create-admin-dsar-request.dto';
import { ListDsarRequestsQueryDto } from './dto/list-dsar-requests-query.dto';
import { DsarService } from './dsar.service';

@ApiTags('DSAR Admin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermissions(Permission.PROCESS_DSAR)
@Controller('admin/dsar')
export class AdminDsarController {
  constructor(private readonly dsar: DsarService) {}

  @Post()
  @ApiOperation({ summary: 'Create a proxy data deletion request' })
  create(
    @CurrentUser() actor: AuthUser,
    @Body() dto: CreateAdminDsarRequestDto,
  ) {
    return this.dsar.createAdminRequest(actor.id, dto.targetUserId, dto.note);
  }

  @Get()
  @ApiOperation({ summary: 'List data deletion requests' })
  list(@Query() query: ListDsarRequestsQueryDto) {
    return this.dsar.list(query);
  }

  @Post(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApprovalAction()
  @ApiOperation({ summary: 'Approve a submitted data deletion request' })
  approve(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dsar.approve(actor.id, id);
  }

  @Post(':id/execute')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SuperAdminGuard)
  @ApiOperation({ summary: 'Anonymize the target of an approved DSAR' })
  execute(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dsar.execute(actor.id, id);
  }

  @Post(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApprovalAction()
  @ApiOperation({ summary: 'Reject an open data deletion request' })
  reject(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dsar.reject(actor.id, id);
  }
}
