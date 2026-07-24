import { Injectable } from '@nestjs/common';
import { ZipArchive } from 'archiver';
import { randomUUID } from 'crypto';
import { PassThrough } from 'stream';
import {
  InvalidMediaAssetException,
  MediaAssetNotFoundException,
  MediaAssetTooLargeException,
  MediaFolderEmptyException,
  MediaFolderNotFoundException,
} from '../../../common/errors/domain.exceptions';
import { toPaginatedData, PaginationInput } from '../../../common/pagination';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { StorageService } from '../../../infra/storage/storage.service';
import { MarketingAsset } from '../entities/marketing-asset.entity';
import { MarketingFolder } from '../entities/marketing-folder.entity';
import { MEDIA_ASSET_MAX_BYTES } from '../marketing.constants';
import {
  CreateMediaFolderDto,
  UpdateMediaFolderDto,
} from '../dto/media.dto';
import { MediaRepository } from './media.repository';

@Injectable()
export class MediaService {
  constructor(
    private readonly mediaRepo: MediaRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditLogger,
  ) {}

  async listFolders(pagination: PaginationInput) {
    const result = await this.mediaRepo.listFolders(pagination);
    const views = await Promise.all(
      result.items.map(async (folder) => {
        const assetCount = await this.mediaRepo.countAssetsByFolderId(
          folder.id,
        );
        return this.toFolderView(folder, assetCount);
      }),
    );

    return {
      message: 'Marketing folders retrieved successfully',
      data: toPaginatedData(views, result.total, {
        page: result.page,
        pageSize: result.pageSize,
      }),
    };
  }

  async getFolder(folderId: string) {
    const folder = await this.findFolderOrFail(folderId);
    const assets = await this.mediaRepo.listAssetsByFolderId(folder.id);
    return {
      message: 'Marketing folder retrieved successfully',
      data: {
        ...this.toFolderView(folder, assets.length),
        assets: assets.map((a) => this.toAssetView(a)),
      },
    };
  }

  async createFolder(actorId: string, dto: CreateMediaFolderDto) {
    const saved = await this.mediaRepo.insertFolder({
      name: dto.name.trim(),
      description: dto.description?.trim() || null,
    });

    this.audit.info({
      action: 'admin.media.folder.create',
      outcome: 'success',
      actorId,
      resourceType: 'marketing_folder',
      resourceId: saved.id,
    });

    return {
      message: 'Marketing folder created',
      data: this.toFolderView(saved, 0),
    };
  }

  async updateFolder(
    actorId: string,
    folderId: string,
    dto: UpdateMediaFolderDto,
  ) {
    const folder = await this.findFolderOrFail(folderId);
    if (dto.name !== undefined) folder.name = dto.name.trim();
    if (dto.description !== undefined) {
      folder.description = dto.description?.trim() || null;
    }
    const saved = await this.mediaRepo.saveFolder(folder);
    const assetCount = await this.mediaRepo.countAssetsByFolderId(saved.id);

    this.audit.info({
      action: 'admin.media.folder.update',
      outcome: 'success',
      actorId,
      resourceType: 'marketing_folder',
      resourceId: saved.id,
    });

    return {
      message: 'Marketing folder updated',
      data: this.toFolderView(saved, assetCount),
    };
  }

  async uploadAsset(
    actorId: string,
    folderId: string,
    file: Express.Multer.File | undefined,
  ) {
    const folder = await this.findFolderOrFail(folderId);
    if (!file?.buffer?.length) {
      throw new InvalidMediaAssetException('File is required');
    }
    if (file.size > MEDIA_ASSET_MAX_BYTES) {
      throw new MediaAssetTooLargeException(MEDIA_ASSET_MAX_BYTES);
    }

    const safeName = this.sanitizeFileName(file.originalname || 'asset.bin');
    const key = `marketing/${folder.id}/${randomUUID()}-${safeName}`;
    const contentType = file.mimetype || 'application/octet-stream';
    const fileUrl = await this.storage.uploadObject(
      key,
      file.buffer,
      contentType,
    );

    const saved = await this.mediaRepo.insertAsset({
      folderId: folder.id,
      fileName: safeName,
      fileUrl,
      contentType,
      sizeBytes: file.size,
    });

    this.audit.info({
      action: 'admin.media.asset.upload',
      outcome: 'success',
      actorId,
      resourceType: 'marketing_asset',
      resourceId: saved.id,
      meta: { folderId: folder.id, fileName: safeName },
    });

    return {
      message: 'Marketing asset uploaded',
      data: this.toAssetView(saved),
    };
  }

  async deleteAsset(actorId: string, assetId: string) {
    const asset = await this.mediaRepo.findAssetById(assetId);
    if (!asset) {
      throw new MediaAssetNotFoundException();
    }
    await this.mediaRepo.deleteAsset(asset.id);
    await this.storage.deleteByPublicUrl(asset.fileUrl);

    this.audit.info({
      action: 'admin.media.asset.delete',
      outcome: 'success',
      actorId,
      resourceType: 'marketing_asset',
      resourceId: asset.id,
      meta: { folderId: asset.folderId },
    });

    return {
      message: 'Marketing asset deleted',
      data: null,
    };
  }

  /**
   * Build a ZIP stream of all assets in a folder for download.
   */
  async buildFolderZip(
    folderId: string,
  ): Promise<{ folderName: string; stream: PassThrough }> {
    const folder = await this.findFolderOrFail(folderId);
    const assets = await this.mediaRepo.listAssetsByFolderId(folder.id);
    if (assets.length === 0) {
      throw new MediaFolderEmptyException();
    }

    const pass = new PassThrough();
    const archive = new ZipArchive({ zlib: { level: 9 } });
    archive.on('error', (err) => pass.destroy(err));
    archive.pipe(pass);

    void (async () => {
      try {
        const usedNames = new Set<string>();
        for (const asset of assets) {
          const buffer = await this.storage.getObjectBufferByPublicUrl(
            asset.fileUrl,
          );
          if (!buffer) continue;
          const entryName = this.uniqueEntryName(asset.fileName, usedNames);
          archive.append(buffer, { name: entryName });
        }
        await archive.finalize();
      } catch (err) {
        archive.abort();
        pass.destroy(err as Error);
      }
    })();

    return { folderName: folder.name, stream: pass };
  }

  private async findFolderOrFail(id: string): Promise<MarketingFolder> {
    const folder = await this.mediaRepo.findFolderById(id);
    if (!folder) {
      throw new MediaFolderNotFoundException();
    }
    return folder;
  }

  private toFolderView(folder: MarketingFolder, assetCount: number) {
    return {
      id: folder.id,
      name: folder.name,
      description: folder.description,
      assetCount,
      createdAt: folder.createdAt.toISOString(),
      updatedAt: folder.updatedAt.toISOString(),
    };
  }

  private toAssetView(asset: MarketingAsset) {
    return {
      id: asset.id,
      folderId: asset.folderId,
      fileName: asset.fileName,
      fileUrl: asset.fileUrl,
      contentType: asset.contentType,
      sizeBytes: asset.sizeBytes,
      createdAt: asset.createdAt.toISOString(),
    };
  }

  private sanitizeFileName(name: string): string {
    return name.replace(/[^\w.\-()+ ]+/g, '_').slice(0, 200) || 'asset.bin';
  }

  private uniqueEntryName(name: string, used: Set<string>): string {
    if (!used.has(name)) {
      used.add(name);
      return name;
    }
    const idx = name.lastIndexOf('.');
    const base = idx > 0 ? name.slice(0, idx) : name;
    const ext = idx > 0 ? name.slice(idx) : '';
    let i = 2;
    let candidate = `${base}-${i}${ext}`;
    while (used.has(candidate)) {
      i += 1;
      candidate = `${base}-${i}${ext}`;
    }
    used.add(candidate);
    return candidate;
  }
}
