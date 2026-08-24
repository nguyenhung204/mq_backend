import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  RMA_EVIDENCE_MAX_BYTES,
  RMA_EVIDENCE_MAX_COUNT,
  RMA_EVIDENCE_MAX_WIDTH,
} from '../../../common/constants/order.constants';
import {
  InvalidRmaEvidenceException,
  RmaEvidenceTooLargeException,
} from '../../../common/errors/domain.exceptions';
import { StorageService } from '../../../infra/storage/storage.service';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class RmaEvidenceImageService {
  constructor(private readonly storageService: StorageService) {}

  async uploadMany(
    rmaId: string,
    files: Express.Multer.File[] | undefined,
    remainingSlots: number,
  ): Promise<string[]> {
    if (!files?.length) {
      throw new InvalidRmaEvidenceException(
        'At least one evidence image is required',
      );
    }
    if (files.length > remainingSlots) {
      throw new InvalidRmaEvidenceException(
        `You can upload at most ${remainingSlots} more image(s) (max ${RMA_EVIDENCE_MAX_COUNT} total)`,
      );
    }
    if (files.length > RMA_EVIDENCE_MAX_COUNT) {
      throw new InvalidRmaEvidenceException(
        `You can upload at most ${RMA_EVIDENCE_MAX_COUNT} images at once`,
      );
    }

    const urls: string[] = [];
    for (const file of files) {
      urls.push(await this.uploadOne(rmaId, file));
    }
    return urls;
  }

  async deleteUrls(urls: string[]): Promise<void> {
    await this.tryDeleteUrls(urls);
  }

  async tryDeleteUrls(urls: string[]): Promise<boolean> {
    if (urls.length === 0) return true;
    const results = await Promise.all(
      urls.map((url) => this.storageService.tryDeleteByPublicUrl(url)),
    );
    return results.every(Boolean);
  }

  async uploadOne(
    rmaId: string,
    file: Express.Multer.File | undefined,
    folder = 'evidence',
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidRmaEvidenceException('Image file is required');
    }
    if (file.size > RMA_EVIDENCE_MAX_BYTES) {
      throw new RmaEvidenceTooLargeException();
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidRmaEvidenceException();
    }

    const webpBuffer = await this.toWebp(file.buffer);
    const key = `rma/${rmaId}/${folder}/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  async uploadRefundProof(
    rmaId: string,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    return this.uploadOne(rmaId, file, 'refund-proof');
  }

  private async toWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: RMA_EVIDENCE_MAX_WIDTH,
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidRmaEvidenceException();
    }
  }
}
