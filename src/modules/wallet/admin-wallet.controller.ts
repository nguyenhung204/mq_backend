import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length } from 'class-validator';
import { IsMoneyString } from '../../common/money/money.validators';
import { Permission } from '../../common/constants/permissions';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Idempotent } from '../../common/decorators/idempotent.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../common/guards/permissions.guard';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletAdjustService } from './wallet-adjust.service';

class AdjustWalletDto {
  @ApiProperty()
  @IsUUID()
  userId: string;

  @ApiProperty({
    description: 'Signed amount: positive credit, negative debit available (non-zero, ±1,000,000)',
    example: '100.00',
  })
  @IsMoneyString({
    allowZero: false,
    allowNegative: true,
    maxDecimals: 2,
    minValue: '-1000000',
    maxValue: '1000000',
    wholeOnly: true,
  })
  amount: string | number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Length(0, 500)
  note?: string;
}

@ApiTags('AdminWallet')
@ApiCookieAuth()
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('admin/wallet')
export class AdminWalletController {
  constructor(private readonly adjustService: WalletAdjustService) {}

  @Post('adjust')
  @HttpCode(HttpStatus.OK)
  @Idempotent()
  @RequirePermissions(Permission.ADJUST_POINTS)
  @ApiOperation({
    summary: 'Manual wallet credit/debit (ADJUST_POINTS), audited + notified',
  })
  adjust(@CurrentUser() actor: AuthUser, @Body() dto: AdjustWalletDto) {
    return this.adjustService.adjust(actor, dto);
  }
}
