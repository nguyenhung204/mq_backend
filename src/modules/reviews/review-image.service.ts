import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  REVIEW_IMAGE_MAX_BYTES,
  REVIEW_IMAGE_MAX_COUNT,
  REVIEW_IMAGE_MAX_WIDTH,
} from '../../common/constants/review.constants';
import {
  InvalidReviewImageException,
  ReviewImageLimitException,
  ReviewImageTooLargeException,
} from '../../common/errors/domain.exceptions';
import { StorageService } from '../../infra/storage/storage.service';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class ReviewImageService {
  constructor(private readonly storageService: StorageService) {}

  async uploadMany(
    reviewId: string,
    files: Express.Multer.File[] | undefined,
    remainingSlots: number,
  ): Promise<string[]> {
    if (!files?.length) {
      throw new InvalidReviewImageException(
        'At least one review image is required',
      );
    }
    if (files.length > remainingSlots) {
      throw new ReviewImageLimitException(
        `You can upload at most ${remainingSlots} more image(s) (max ${REVIEW_IMAGE_MAX_COUNT} total)`,
      );
    }
    if (files.length > REVIEW_IMAGE_MAX_COUNT) {
      throw new ReviewImageLimitException(
        `You can upload at most ${REVIEW_IMAGE_MAX_COUNT} images at once`,
      );
    }

    const urls: string[] = [];
    for (const file of files) {
      urls.push(await this.uploadOne(reviewId, file));
    }
    return urls;
  }

  async deleteUrls(urls: string[]): Promise<void> {
    await Promise.all(
      urls.map((url) => this.storageService.deleteByPublicUrl(url)),
    );
  }

  private async uploadOne(
    reviewId: string,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidReviewImageException('Image file is required');
    }
    if (file.size > REVIEW_IMAGE_MAX_BYTES) {
      throw new ReviewImageTooLargeException();
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidReviewImageException();
    }

    const webpBuffer = await this.toWebp(file.buffer);
    const key = `reviews/${reviewId}/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  private async toWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer)
        .rotate()
        .resize({
          width: REVIEW_IMAGE_MAX_WIDTH,
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw new InvalidReviewImageException();
    }
  }
}
