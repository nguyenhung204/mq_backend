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
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  ConfirmWalletPinDto,
  ListMyWithdrawalsQueryDto,
  ListTransferRecipientsQueryDto,
  ListWalletTxQueryDto,
  TransferDto,
  TransferPreviewDto,
  WithdrawDto,
} from './dto/wallet.dto';
import { WalletPayoutService } from './wallet-payout.service';
import { WalletService } from './wallet.service';

@ApiTags('Wallet')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('wallet')
export class WalletController {
  constructor(
    private readonly wallet: WalletService,
    private readonly payouts: WalletPayoutService,
  ) {}

  @Post('pin/request-otp')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.SET_WALLET_PIN)
  @ApiOperation({ summary: 'Request OTP to set/change wallet PIN' })
  requestPinOtp(@CurrentUser() user: AuthUser) {
    return this.wallet.requestPinOtp(user);
  }

  @Post('pin/confirm')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.SET_WALLET_PIN)
  @ApiOperation({ summary: 'Confirm OTP and set 6-digit wallet PIN' })
  confirmPin(@CurrentUser() user: AuthUser, @Body() dto: ConfirmWalletPinDto) {
    return this.wallet.confirmPin(user, dto);
  }

  @Get()
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'Get own wallet balances' })
  async getWallet(@CurrentUser() user: AuthUser) {
    const data = await this.wallet.getMyWallet(user.id);
    return { message: 'OK', data };
  }

  @Get('transactions')
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'List own wallet transactions' })
  async listTx(
    @CurrentUser() user: AuthUser,
    @Query() query: ListWalletTxQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const data = await this.wallet.listTransactions(user.id, pagination);
    return { message: 'OK', data };
  }

  @Post('transfer/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(Permission.TRANSFER_P2P)
  @ApiOperation({
    summary:
      'Preview P2P recipient: email = any ACTIVE user; userId = ACTIVE downline only',
  })
  async preview(
    @CurrentUser() user: AuthUser,
    @Body() dto: TransferPreviewDto,
  ) {
    const data = await this.wallet.previewTransfer(user.id, dto);
    return { message: 'OK', data };
  }

  @Get('transfer/recipients')
  @RequirePermissions(Permission.TRANSFER_P2P)
  @ApiOperation({
    summary:
      'List ACTIVE downline for P2P picker (no global user search). Outside network → use email.',
  })
  async listTransferRecipients(
    @CurrentUser() user: AuthUser,
    @Query() query: ListTransferRecipientsQueryDto,
  ) {
    const data = await this.wallet.listTransferRecipients(user.id, query);
    return { message: 'OK', data };
  }

  @Post('transfer')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.TRANSFER_P2P)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this P2P attempt. Retry same key+body → replay; new transfer → new key.',
  })
  @ApiOperation({ summary: 'P2P transfer with wallet PIN (idempotent)' })
  transfer(@CurrentUser() user: AuthUser, @Body() dto: TransferDto) {
    return this.wallet.transfer(user, dto);
  }

  @Post('withdraw')
  @HttpCode(HttpStatus.CREATED)
  @Idempotent()
  @RequirePermissions(Permission.CREATE_PAYOUT)
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description:
      'Client UUID for this withdraw attempt. Retry same key+body → replay; new amount/bank → new key.',
  })
  @ApiOperation({
    summary: 'Create personal wallet withdrawal request (idempotent)',
  })
  withdraw(@CurrentUser() user: AuthUser, @Body() dto: WithdrawDto) {
    return this.payouts.create(user, dto);
  }

  @Get('withdraw/rules')
  @RequirePermissions(Permission.CREATE_PAYOUT)
  @ApiOperation({ summary: 'MQ-05: own withdrawal limits and the next day a request is allowed' })
  async withdrawRules(@CurrentUser() user: AuthUser) {
    return { message: 'OK', data: await this.payouts.withdrawRules(user.id) };
  }

  @Get('withdrawals')
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'List own wallet withdrawal requests' })
  async listWithdrawals(
    @CurrentUser() user: AuthUser,
    @Query() query: ListMyWithdrawalsQueryDto,
  ) {
    const pagination = normalizePagination(query.page, query.pageSize);
    const data = await this.payouts.listMine(user.id, {
      ...pagination,
      status: query.status as PayoutRequestStatus | undefined,
    });
    return { message: 'OK', data };
  }

  @Get('withdrawals/:payoutId')
  @RequirePermissions(Permission.VIEW_WALLET)
  @ApiOperation({ summary: 'Get own wallet withdrawal request detail' })
  async getWithdrawal(
    @CurrentUser() user: AuthUser,
    @Param('payoutId', ParseUUIDPipe) payoutId: string,
  ) {
    const data = await this.payouts.getMine(user.id, payoutId);
    return { message: 'OK', data };
  }
}
