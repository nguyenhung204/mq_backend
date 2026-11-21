import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { RegionInvalidException } from '../../common/errors/domain.exceptions';
import { Region } from './entities/region.entity';
import { RegionClock } from './region-clock';

/** Region codes are upper case; the client may send them in any case ('tw'). Anything else is left to fail the lookup. */
export function normaliseRegionCode(input: unknown): string {
  return typeof input === 'string' ? input.trim().toUpperCase() : '';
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

  /** The region, or 400 REGION_INVALID when it is unknown (a switched-off region is fine: reading history). */
  async assertKnown(code: unknown, manager?: EntityManager): Promise<Region> {
    const region = await this.find(code, manager);
    if (!region) throw new RegionInvalidException(code);
    return region;
  }

  async clockFor(code: unknown): Promise<RegionClock> {
    const region = await this.assertKnown(code);
    return new RegionClock(region.code, region.ianaTz);
  }
}
