import {
  Controller,
  Get,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { BannerLang } from '../../../common/constants/banner-lang';
import { PublicBannersQueryDto } from '../dto/banner.dto';
import { BannersService } from './banners.service';

@ApiTags('Banners')
@Controller('banners')
export class BannersController {
  constructor(private readonly bannersService: BannersService) {}

  @Get()
  @ApiOperation({ summary: 'Public active banners (cached in Redis)' })
  list(@Query() query: PublicBannersQueryDto) {
    return this.bannersService.listPublic(query.lang ?? BannerLang.VI);
  }
}
