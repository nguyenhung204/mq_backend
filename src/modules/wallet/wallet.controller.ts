import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
import { normalizePagination } from '../../common/pagination';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import {
  ConfirmWalletPinDto,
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
  @ApiOperation({ summary: 'Preview P2P recipient by email or userId' })
  async preview(
    @CurrentUser() user: AuthUser,
    @Body() dto: TransferPreviewDto,
  ) {
    const data = await this.wallet.previewTransfer(user.id, dto);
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
}
