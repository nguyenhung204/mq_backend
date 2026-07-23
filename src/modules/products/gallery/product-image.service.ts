import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  InvalidProductImageException,
  ProductImageTooLargeException,
} from '../../../common/errors/domain.exceptions';
import { StorageService } from '../../../infra/storage/storage.service';
import {
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_COUNT,
  PRODUCT_IMAGE_MAX_WIDTH,
} from './product-image.constants';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class ProductImageService {
  constructor(private readonly storageService: StorageService) {}

  async uploadMany(
    shopId: string,
    files: Express.Multer.File[] | undefined,
  ): Promise<string[]> {
    if (!files?.length) {
      throw new InvalidProductImageException('At least one image file is required');
    }
    if (files.length > PRODUCT_IMAGE_MAX_COUNT) {
      throw new InvalidProductImageException(
        `You can upload at most ${PRODUCT_IMAGE_MAX_COUNT} images at once`,
      );
    }

    const urls: string[] = [];
    for (const file of files) {
      urls.push(await this.uploadOne(shopId, file));
    }
    return urls;
  }

  async uploadOne(
    shopId: string,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidProductImageException('Image file is required');
    }
    if (file.size > PRODUCT_IMAGE_MAX_BYTES) {
      throw new ProductImageTooLargeException(PRODUCT_IMAGE_MAX_BYTES);
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidProductImageException();
    }

    const webpBuffer = await this.toWebp(file.buffer);
    const key = `products/${shopId}/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  async deleteRemoved(previous: string[], next: string[]): Promise<void> {
    const nextSet = new Set(next);
    const removed = previous.filter((url) => !nextSet.has(url));
    await Promise.all(
      removed.map((url) => this.storageService.deleteByPublicUrl(url)),
    );
  }

  async deleteAll(urls: string[]): Promise<void> {
    await Promise.all(
      urls.map((url) => this.storageService.deleteByPublicUrl(url)),
    );
  }

  private async toWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: PRODUCT_IMAGE_MAX_WIDTH,
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidProductImageException();
    }
  }
}
