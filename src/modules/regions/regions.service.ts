import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { RegionInvalidException } from '../../common/errors/domain.exceptions';
import { Region } from './entities/region.entity';
import { RegionClock, SEED_REGIONS, seedRegionClock } from './region-clock';

/**
 * Region codes are upper case; the client may send them in any case ('tw') and with surrounding spaces. Anything that is not
 * 2 to 8 ASCII letters after the trim (NUL and other control characters, digits, non-ASCII look-alikes such as the long s)
 * becomes '' and fails the lookup with REGION_INVALID WITHOUT reaching the database (a NUL byte is a Postgres error 22021).
 */
export function normaliseRegionCode(input: unknown): string {
  if (typeof input !== 'string') return '';
  const t = input.trim();
  return /^[A-Za-z]{2,8}$/.test(t) ? t.toUpperCase() : '';
}

/**
 * C3a: the region catalog. Looks a region up, checks that it exists and is switched on, and builds the calendar
 * (RegionClock) of a region from its IANA zone.
 */
@Injectable()
export class RegionsService {
  constructor(
    @InjectRepository(Region) private readonly regions: Repository<Region>,
  ) {}

  list(opts: { enabledOnly?: boolean } = {}): Promise<Region[]> {
    return this.regions.find({
      where: opts.enabledOnly ? { enabled: true } : {},
      order: { code: 'ASC' },
    });
  }

  find(code: unknown, manager?: EntityManager): Promise<Region | null> {
    const normalised = normaliseRegionCode(code);
    if (!normalised) return Promise.resolve(null);
    const repo = manager ? manager.getRepository(Region) : this.regions;
    return repo.findOne({ where: { code: normalised } });
  }

  /** The region, or 400 REGION_INVALID when it is unknown or switched off. Use for anything that STARTS something new. */
  async assertEnabled(code: unknown, manager?: EntityManager): Promise<Region> {
    const region = await this.find(code, manager);
    if (!region || !region.enabled) throw new RegionInvalidException(code);
    return region;
  }

  /**
   * Inside a transaction: the region must be enabled AND stays so until the transaction ends (the row is read with
   * FOR SHARE, so a concurrent switch-off waits for the commit). Closes the window between the early check and the insert.
   */
  async assertEnabledLocked(code: unknown, manager: EntityManager): Promise<Region> {
    const normalised = normaliseRegionCode(code);
    const region = normalised
      ? await manager
          .getRepository(Region)
          .createQueryBuilder('r')
          .setLock('pessimistic_read')
          .where('r.code = :code', { code: normalised })
          .getOne()
      : null;
    if (!region || !region.enabled) throw new RegionInvalidException(code);
    return region;
  }

  /** The region, or 400 REGION_INVALID when it is unknown (a switched-off region is fine: reading history). */
  async assertKnown(code: unknown, manager?: EntityManager): Promise<Region> {
    const region = await this.find(code, manager);
    if (!region) throw new RegionInvalidException(code);
    return region;
  }

  /**
   * Calendar of a region. A launch region whose row still carries its launch zone gets its FIXED-offset clock (the
   * contract constant, same as the TW helpers); any other row gets an IANA-zone clock.
   */
  async clockFor(code: unknown): Promise<RegionClock> {
    const region = await this.assertKnown(code);
    const seed = SEED_REGIONS.find((r) => r.code === region.code);
    if (seed && seed.ianaTz === region.ianaTz) return seedRegionClock(seed.code);
    return new RegionClock(region.code, region.ianaTz);
  }
}
