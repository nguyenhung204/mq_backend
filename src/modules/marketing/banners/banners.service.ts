import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import { BannerLang, PUBLIC_BANNER_LANGS } from '../../../common/constants/banner-lang';
import { RedisKeys } from '../../../common/constants/redis-keys';
import {
  BannerImageTooLargeException,
  BannerNotFoundException,
  InvalidBannerImageException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { RedisService } from '../../../infra/redis/redis.service';
import { StorageService } from '../../../infra/storage/storage.service';
import { Banner } from '../entities/banner.entity';
import {
  BANNER_IMAGE_HEIGHT,
  BANNER_IMAGE_MAX_BYTES,
  BANNER_IMAGE_WIDTH,
  BANNERS_CACHE_TTL_SECONDS,
} from '../marketing.constants';
import { CreateBannerDto, UpdateBannerDto } from '../dto/banner.dto';
import { BannersRepository, ListBannersFilter } from './banners.repository';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class BannersService {
  constructor(
    private readonly bannersRepo: BannersRepository,
    private readonly storage: StorageService,
    private readonly redis: RedisService,
    private readonly audit: AuditLogger,
  ) {}

  async listPublic(lang: BannerLang = BannerLang.VI) {
    const cacheKey = RedisKeys.publicBanners(lang);
    const cached = await this.redis.getJson<
      ReturnType<BannersService['toView']>[]
    >(cacheKey);
    if (cached) {
      return {
        message: 'Banners retrieved successfully',
        data: cached,
      };
    }

    const items = await this.bannersRepo.listActiveByLang(lang);
    const views = items.map((b) => this.toView(b));
    await this.redis.setJson(cacheKey, views, BANNERS_CACHE_TTL_SECONDS);

    return {
      message: 'Banners retrieved successfully',
      data: views,
    };
  }

  async listAdmin(filter: ListBannersFilter) {
    const result = await this.bannersRepo.list(filter);
    return {
      message: 'Banners retrieved successfully',
      data: toPaginatedData(
        result.items.map((b) => this.toView(b)),
        result.total,
        { page: result.page, pageSize: result.pageSize },
      ),
    };
  }

  async getAdmin(bannerId: string) {
    const banner = await this.findOrFail(bannerId);
    return {
      message: 'Banner retrieved successfully',
      data: this.toView(banner),
    };
  }

  async create(
    actorId: string,
    dto: CreateBannerDto,
    file: Express.Multer.File | undefined,
  ) {
    const imageUrl = await this.uploadImage(file);
    const saved = await this.bannersRepo.insert({
      title: dto.title.trim(),
      imageUrl,
      linkUrl: dto.linkUrl?.trim() || null,
      lang: dto.lang,
      sortOrder: dto.sortOrder ?? 0,
      isActive: dto.isActive ?? true,
    });

    await this.invalidatePublicCache();

    this.audit.info({
      action: 'admin.banner.create',
      outcome: 'success',
      actorId,
      resourceType: 'banner',
      resourceId: saved.id,
      meta: { lang: saved.lang },
    });

    return {
      message: 'Banner published successfully',
      data: this.toView(saved),
    };
  }

  async update(
    actorId: string,
    bannerId: string,
    dto: UpdateBannerDto,
    file?: Express.Multer.File,
  ) {
    const banner = await this.findOrFail(bannerId);
    const previousImage = banner.imageUrl;

    if (dto.title !== undefined) banner.title = dto.title.trim();
    if (dto.linkUrl !== undefined) {
      banner.linkUrl = dto.linkUrl?.trim() || null;
    }
    if (dto.lang !== undefined) banner.lang = dto.lang;
    if (dto.sortOrder !== undefined) banner.sortOrder = dto.sortOrder;
    if (dto.isActive !== undefined) banner.isActive = dto.isActive;

    if (file) {
      banner.imageUrl = await this.uploadImage(file);
    }

    const saved = await this.bannersRepo.save(banner);
    if (file && previousImage !== saved.imageUrl) {
      await this.storage.deleteByPublicUrl(previousImage);
    }

    await this.invalidatePublicCache();

    this.audit.info({
      action: 'admin.banner.update',
      outcome: 'success',
      actorId,
      resourceType: 'banner',
      resourceId: saved.id,
    });

    return {
      message: 'Banner published successfully',
      data: this.toView(saved),
    };
  }

  async remove(actorId: string, bannerId: string) {
    const banner = await this.findOrFail(bannerId);
    await this.bannersRepo.delete(banner.id);
    await this.storage.deleteByPublicUrl(banner.imageUrl);
    await this.invalidatePublicCache();

    this.audit.info({
      action: 'admin.banner.delete',
      outcome: 'success',
      actorId,
      resourceType: 'banner',
      resourceId: banner.id,
    });

    return {
      message: 'Banner deleted successfully',
      data: null,
    };
  }

  toView(banner: Banner) {
    return {
      id: banner.id,
      title: banner.title,
      imageUrl: banner.imageUrl,
      linkUrl: banner.linkUrl,
      lang: banner.lang,
      sortOrder: banner.sortOrder,
      isActive: banner.isActive,
      createdAt: banner.createdAt.toISOString(),
      updatedAt: banner.updatedAt.toISOString(),
    };
  }

  private async findOrFail(id: string): Promise<Banner> {
    const banner = await this.bannersRepo.findById(id);
    if (!banner) {
      throw new BannerNotFoundException();
    }
    return banner;
  }

  private async invalidatePublicCache(): Promise<void> {
    // Public cache keys are only VI/EN/TW (each payload already merges ALL).
    await this.redis.del(
      ...PUBLIC_BANNER_LANGS.map((lang) => RedisKeys.publicBanners(lang)),
    );
  }

  private async uploadImage(
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidBannerImageException('Banner image is required');
    }
    if (file.size > BANNER_IMAGE_MAX_BYTES) {
      throw new BannerImageTooLargeException(BANNER_IMAGE_MAX_BYTES);
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidBannerImageException();
    }

    let webp: Buffer;
    try {
      webp = await sharp(file.buffer, { animated: false })
        .rotate()
        .resize({
          width: BANNER_IMAGE_WIDTH,
          height: BANNER_IMAGE_HEIGHT,
          fit: 'cover',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidBannerImageException();
    }

    const key = `banners/${randomUUID()}.webp`;
    return this.storage.uploadObject(key, webp, 'image/webp');
  }
}
