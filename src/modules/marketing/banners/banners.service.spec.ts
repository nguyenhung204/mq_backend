import {
  BannerLang,
  PUBLIC_BANNER_LANGS,
} from '../../../common/constants/banner-lang';
import { RedisKeys } from '../../../common/constants/redis-keys';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { RedisService } from '../../../infra/redis/redis.service';
import { StorageService } from '../../../infra/storage/storage.service';
import { BannersRepository } from './banners.repository';
import { BannersService } from './banners.service';

describe('BannersService', () => {
  const bannersRepo = {
    listActiveByLang: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    insert: jest.fn(),
    save: jest.fn(),
    delete: jest.fn(),
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteByPublicUrl: jest.fn(),
  };
  const redis = {
    getJson: jest.fn(),
    setJson: jest.fn(),
    del: jest.fn(),
  };
  const audit = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };

  const service = new BannersService(
    bannersRepo as unknown as BannersRepository,
    storage as unknown as StorageService,
    redis as unknown as RedisService,
    audit as unknown as AuditLogger,
  );

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns cached public banners when present', async () => {
    const cached = [{ id: 'b1', title: 'Hi', lang: BannerLang.VI }];
    redis.getJson.mockResolvedValue(cached);

    const result = await service.listPublic(BannerLang.VI);

    expect(result.data).toEqual(cached);
    expect(bannersRepo.listActiveByLang).not.toHaveBeenCalled();
  });

  it('loads DB and caches when Redis miss (locale + ALL)', async () => {
    redis.getJson.mockResolvedValue(null);
    bannersRepo.listActiveByLang.mockResolvedValue([
      {
        id: 'b1',
        title: 'Banner',
        imageUrl: 'https://cdn/x.webp',
        linkUrl: null,
        lang: BannerLang.VI,
        sortOrder: 0,
        isActive: true,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-01T00:00:00.000Z'),
      },
      {
        id: 'b-all',
        title: 'Global',
        imageUrl: 'https://cdn/g.webp',
        linkUrl: null,
        lang: BannerLang.ALL,
        sortOrder: 1,
        isActive: true,
        createdAt: new Date('2026-07-01T00:00:00.000Z'),
        updatedAt: new Date('2026-07-01T00:00:00.000Z'),
      },
    ]);

    const result = await service.listPublic(BannerLang.VI);

    expect(result.data).toHaveLength(2);
    expect(result.data.map((b) => b.lang)).toEqual([
      BannerLang.VI,
      BannerLang.ALL,
    ]);
    expect(redis.setJson).toHaveBeenCalledWith(
      RedisKeys.publicBanners(BannerLang.VI),
      expect.any(Array),
      expect.any(Number),
    );
  });

  it('invalidates public locale caches on delete', async () => {
    bannersRepo.findById.mockResolvedValue({
      id: 'b1',
      imageUrl: 'https://cdn/x.webp',
    });
    bannersRepo.delete.mockResolvedValue(undefined);

    await service.remove('admin', 'b1');

    expect(redis.del).toHaveBeenCalledWith(
      ...PUBLIC_BANNER_LANGS.map((lang) => RedisKeys.publicBanners(lang)),
    );
    expect(storage.deleteByPublicUrl).toHaveBeenCalledWith(
      'https://cdn/x.webp',
    );
  });
});
