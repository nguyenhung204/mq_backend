import {
  Body,
  Controller,
  Delete,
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
import { Throttle } from '@nestjs/throttler';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent, IdempotentRedact } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { CreateSubAccountDto } from './dto/sub-account.dto';
import { SubAccountsService } from './sub-accounts.service';

/**
 * C4: the OWNER's routes. Nothing here takes an account id: every route works on the signed-in account only, so there
 * is no id to forge (IDOR). A sub-account that logs in with its own email + password uses the same routes for ITS
 * own sub-accounts. Static paths (`invites`) come before `invites/:id`.
 */
@ApiTags('SubAccounts')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('sub-accounts')
export class SubAccountsController {
  constructor(private readonly subAccounts: SubAccountsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Create a sub-account under my account (own unique email; a code to set its password is emailed). 409 SUB_ACCOUNT_LIMIT at the cap, SUB_ACCOUNT_DEPTH_LIMIT when nested too deep, EMAIL_ALREADY_IN_USE.',
  })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateSubAccountDto) {
    return this.subAccounts.createByOwner(user, dto);
  }

  @Get()
  @RequirePermissions(Permission.VIEW_SUB_ACCOUNTS)
  @ApiOperation({ summary: 'My direct live sub-accounts, paginated, with the counter and the cap' })
  list(@CurrentUser() user: AuthUser, @Query() q: PaginationQueryDto) {
    return this.subAccounts.listMine(user, normalizePagination(q.page, q.pageSize));
  }

  @Post('invites')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @IdempotentRedact('data.token') // the one-time token is never kept in the idempotency store
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Create a one-time invite token (valid 7 days). The token is returned only in this response; the person registers with it (POST /auth/register inviteToken) and becomes my sub-account.',
  })
  createInvite(@CurrentUser() user: AuthUser) {
    return this.subAccounts.createInvite(user);
  }

  @Get('invites')
  @RequirePermissions(Permission.VIEW_SUB_ACCOUNTS)
  @ApiOperation({ summary: 'My invites (never returns the token): PENDING / USED / REVOKED / EXPIRED' })
  listInvites(@CurrentUser() user: AuthUser, @Query() q: PaginationQueryDto) {
    return this.subAccounts.listInvites(user, normalizePagination(q.page, q.pageSize));
  }

  @Delete('invites/:id')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'Revoke one of my pending invites (someone else\'s invite: 404)' })
  revokeInvite(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.subAccounts.revokeInvite(user, id);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions(Permission.CREATE_SUB_ACCOUNT)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary:
      'Withdraw one of MY sub-accounts that nobody has confirmed yet (PENDING_ACTIVATION, e.g. a mistyped e-mail): the slot and the e-mail are freed. Someone else\'s or an unknown id: 404; an account that was already confirmed: 409 SUB_ACCOUNT_NOT_PENDING',
  })
  withdraw(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.subAccounts.withdraw(user, id);
  }
}
