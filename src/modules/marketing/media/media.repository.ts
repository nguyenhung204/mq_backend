import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  getSkipTake,
  PaginatedResult,
  PaginationInput,
} from '../../../common/pagination';
import { MarketingAsset } from '../entities/marketing-asset.entity';
import { MarketingFolder } from '../entities/marketing-folder.entity';

@Injectable()
export class MediaRepository {
  constructor(
    @InjectRepository(MarketingFolder)
    private readonly folders: Repository<MarketingFolder>,
    @InjectRepository(MarketingAsset)
    private readonly assets: Repository<MarketingAsset>,
  ) {}

  async findFolderById(id: string): Promise<MarketingFolder | null> {
    return this.folders.findOne({ where: { id } });
  }

  async insertFolder(data: {
    name: string;
    description: string | null;
  }): Promise<MarketingFolder> {
    const row = this.folders.create(data);
    return this.folders.save(row);
  }

  async saveFolder(folder: MarketingFolder): Promise<MarketingFolder> {
    return this.folders.save(folder);
  }

  async listFolders(
    pagination: PaginationInput,
  ): Promise<PaginatedResult<MarketingFolder>> {
    const { skip, take } = getSkipTake(pagination);
    const [items, total] = await this.folders.findAndCount({
      order: { createdAt: 'DESC' },
      skip,
      take,
    });
    return {
      items,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    };
  }

  async findAssetById(id: string): Promise<MarketingAsset | null> {
    return this.assets.findOne({ where: { id } });
  }

  async listAssetsByFolderId(folderId: string): Promise<MarketingAsset[]> {
    return this.assets.find({
      where: { folderId },
      order: { createdAt: 'ASC' },
    });
  }

  async insertAsset(data: {
    folderId: string;
    fileName: string;
    fileUrl: string;
    contentType: string;
    sizeBytes: number;
  }): Promise<MarketingAsset> {
    const row = this.assets.create(data);
    return this.assets.save(row);
  }

  async deleteAsset(id: string): Promise<void> {
    await this.assets.delete({ id });
  }

  async countAssetsByFolderId(folderId: string): Promise<number> {
    return this.assets.count({ where: { folderId } });
  }
}
