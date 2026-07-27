import { BannerLang } from '../../../common/constants/banner-lang';
import { BannersRepository } from './banners.repository';

describe('BannersRepository.listActiveByLang', () => {
  const getMany = jest.fn();
  const find = jest.fn();
  const qb = {
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    orderBy: jest.fn().mockReturnThis(),
    addOrderBy: jest.fn().mockReturnThis(),
    getMany,
  };
  const orm = {
    find,
    createQueryBuilder: jest.fn(() => qb),
  };

  const repo = new BannersRepository(orm as never);

  beforeEach(() => {
    jest.clearAllMocks();
    getMany.mockResolvedValue([]);
    find.mockResolvedValue([]);
  });

  it('queries locale + ALL for public languages', async () => {
    await repo.listActiveByLang(BannerLang.EN);
    expect(orm.createQueryBuilder).toHaveBeenCalledWith('banner');
    expect(qb.andWhere).toHaveBeenCalledWith('banner.lang IN (:...langs)', {
      langs: [BannerLang.EN, BannerLang.ALL],
    });
    expect(getMany).toHaveBeenCalled();
  });

  it('queries only ALL when lang is ALL', async () => {
    await repo.listActiveByLang(BannerLang.ALL);
    expect(find).toHaveBeenCalledWith({
      where: { lang: BannerLang.ALL, isActive: true },
      order: { sortOrder: 'ASC', createdAt: 'DESC' },
    });
    expect(orm.createQueryBuilder).not.toHaveBeenCalled();
  });
});
