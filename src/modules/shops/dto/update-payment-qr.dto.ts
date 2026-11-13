import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class UpdatePaymentQrDto {
  @ApiProperty({ description: 'Wallet PIN (6 digits) — re-auth for payout destination changes' })
  @IsString()
  @Matches(/^\d{6}$/)
  pin: string;
}
