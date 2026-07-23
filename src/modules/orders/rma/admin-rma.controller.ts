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
import { Permission } from '../../../common/constants/permissions';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RequirePermissions } from '../../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../../common/guards/permissions.guard';
import { normalizePagination } from '../../../common/pagination';
import { AuthUser } from '../../auth/strategies/jwt.strategy';
import { ListRmaQueryDto } from '../dto/list-rma-query.dto';
import {
  ApproveRmaDto,
  MarkRefundedDto,
  RejectRmaDto,
} from '../dto/review-rma.dto';
import { RmaService } from './rma.service';

@ApiTags('RmaAdmin')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/rma')
export class AdminRmaController {
  constructor(private readonly rmaService: RmaService) {}

  @Get()
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Admin/Accountant RMA inbox' })
  list(@CurrentUser() user: AuthUser, @Query() query: ListRmaQueryDto) {
    const pagination = normalizePagination(query.page, query.pageSize);
    return this.rmaService.listAdmin(user.roles, {
      status: query.status,
      ...pagination,
    });
  }

  @Get(':rmaId')
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary: 'Admin/Accountant RMA detail (includes orderCode + orderStatus)',
  })
  getById(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
  ) {
    return this.rmaService.getAdminById(user.roles, rmaId);
  }

  @Post(':rmaId/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Approve RMA → order REFUND_APPROVED (no payment gateway; external refund)',
  })
  approve(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: ApproveRmaDto,
  ) {
    return this.rmaService.approve(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({ summary: 'Reject RMA' })
  reject(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: RejectRmaDto,
  ) {
    return this.rmaService.reject(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }

  @Post(':rmaId/mark-refunded')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.PROCESS_RMA)
  @ApiOperation({
    summary:
      'Accountant confirm external refund → order REFUNDED, RMA CLOSED',
  })
  markRefunded(
    @CurrentUser() user: AuthUser,
    @Param('rmaId', ParseUUIDPipe) rmaId: string,
    @Body() dto: MarkRefundedDto,
  ) {
    return this.rmaService.markRefunded(
      user.id,
      user.roles,
      rmaId,
      dto.note,
    );
  }
}
