import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

export class FeaturedReviewsQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: 5,
    default: 4,
    description: 'Minimum star rating (inclusive)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  minRating: number = 4;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 50,
    default: 12,
    description: 'Max reviews to return',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit: number = 12;
}
