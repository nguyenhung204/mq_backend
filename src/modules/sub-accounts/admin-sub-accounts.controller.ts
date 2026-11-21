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
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { AdminCreateSubAccountDto, DiscardPendingDto, SubAccountTreeQueryDto } from './dto/sub-account.dto';
import { SubAccountsService } from './sub-accounts.service';

/** C4: staff side. Create on behalf of an account (ADMIN / SUPER_ADMIN, reason required), read the nested tree and the root. */
@ApiTags('AdminSubAccounts')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/accounts')
export class AdminSubAccountsController {
  constructor(private readonly subAccounts: SubAccountsService) {}

  @Post(':id/sub-accounts')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT_FOR)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'ADMIN / SUPER_ADMIN: create a sub-account under account :id (reason required, audited). Same cap / depth rules as the owner.',
  })
  create(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminCreateSubAccountDto,
  ) {
    return this.subAccounts.createByAdmin(user, id, dto);
  }

  @Post(':id/discard-pending')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT_FOR)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'ADMIN / SUPER_ADMIN: discard an unclaimed (PENDING_ACTIVATION) sub-account (reason required, audited; the owner slot and the e-mail are freed). Lock / unlock of such an account answers 409 ACCOUNT_PENDING_ACTIVATION.',
  })
  discardPending(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DiscardPendingDto,
  ) {
    return this.subAccounts.adminDiscard(user, id, dto.reason);
  }

  @Get(':id/sub-accounts')
  @RequirePermissions(Permission.VIEW_USERS)
  @ApiOperation({ summary: 'Nested live sub-accounts below account :id (breadth first, bounded by maxDepth and limit)' })
  tree(@Param('id', ParseUUIDPipe) id: string, @Query() q: SubAccountTreeQueryDto) {
    return this.subAccounts.tree(id, { maxDepth: q.maxDepth, limit: q.limit });
  }

  @Get(':id/root')
  @RequirePermissions(Permission.VIEW_USERS)
  @ApiOperation({ summary: 'Owner chain depth and root account of account :id' })
  root(@Param('id', ParseUUIDPipe) id: string) {
    return this.subAccounts.rootOf(id);
  }
}
