import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BannerLang } from '../../../common/constants/banner-lang';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { Banner } from '../entities/banner.entity';

export interface InsertBannerData {
  title: string;
  imageUrl: string;
  linkUrl: string | null;
  lang: BannerLang;
  sortOrder: number;
  isActive: boolean;
}

export interface ListBannersFilter extends PaginationInput {
  lang?: BannerLang;
  isActive?: boolean;
}

@Injectable()
export class BannersRepository {
  constructor(
    @InjectRepository(Banner)
    private readonly orm: Repository<Banner>,
  ) {}

  async findById(id: string): Promise<Banner | null> {
    return this.orm.findOne({ where: { id } });
  }

  async insert(data: InsertBannerData): Promise<Banner> {
    const row = this.orm.create(data);
    return this.orm.save(row);
  }

  async save(banner: Banner): Promise<Banner> {
    return this.orm.save(banner);
  }

  async delete(id: string): Promise<void> {
    await this.orm.delete({ id });
  }

  async list(filter: ListBannersFilter): Promise<PaginatedResult<Banner>> {
    const qb = this.orm.createQueryBuilder('banner');

    if (filter.lang) {
      qb.andWhere('banner.lang = :lang', { lang: filter.lang });
    }
    if (filter.isActive !== undefined) {
      qb.andWhere('banner.isActive = :isActive', {
        isActive: filter.isActive,
      });
    }

    const { skip, take } = getSkipTake(filter);
    qb.orderBy('banner.sortOrder', 'ASC')
      .addOrderBy('banner.createdAt', 'DESC')
      .skip(skip)
      .take(take);

    const [items, total] = await qb.getManyAndCount();
    return { items, total, page: filter.page, pageSize: filter.pageSize };
  }

  async listActiveByLang(lang: BannerLang): Promise<Banner[]> {
    // Public locale: include language-specific + global (ALL) banners.
    if (lang === BannerLang.ALL) {
      return this.orm.find({
        where: { lang: BannerLang.ALL, isActive: true },
        order: { sortOrder: 'ASC', createdAt: 'DESC' },
      });
    }

    return this.orm
      .createQueryBuilder('banner')
      .where('banner.isActive = :active', { active: true })
      .andWhere('banner.lang IN (:...langs)', {
        langs: [lang, BannerLang.ALL],
      })
      .orderBy('banner.sortOrder', 'ASC')
      .addOrderBy('banner.createdAt', 'DESC')
      .getMany();
  }
}
