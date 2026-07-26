import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { REVIEW_REPLY_MAX_LENGTH } from '../../../common/constants/review.constants';

export class ReplyReviewDto {
  @ApiProperty({ maxLength: REVIEW_REPLY_MAX_LENGTH })
  @IsString()
  @MinLength(1)
  @MaxLength(REVIEW_REPLY_MAX_LENGTH)
  body: string;
}
