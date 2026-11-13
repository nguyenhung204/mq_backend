import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  InvalidShopDocumentException,
  ShopDocumentTooLargeException,
} from '../../common/errors/domain.exceptions';
import { StorageService } from '../../infra/storage/storage.service';
import { SHOP_DOCUMENT_MAX_BYTES } from './shop.constants';

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PDF_MIME_TYPE = 'application/pdf';
/** N8: every real PDF starts with this; the declared mimetype is client-controlled. */
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

@Injectable()
export class ShopDocumentService {
  constructor(private readonly storageService: StorageService) {}

  /**
   * Validates and uploads the application document.
   * Images are converted to WebP; PDFs are stored as-is.
   */
  async upload(
    ownerId: string,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidShopDocumentException('Document file is required');
    }
    if (file.size > SHOP_DOCUMENT_MAX_BYTES) {
      throw new ShopDocumentTooLargeException(SHOP_DOCUMENT_MAX_BYTES);
    }

    if (file.mimetype === PDF_MIME_TYPE) {
      if (!file.buffer.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)) {
        throw new InvalidShopDocumentException();
      }
      const key = `shop-documents/${ownerId}/${randomUUID()}.pdf`;
      return this.storageService.uploadObject(key, file.buffer, PDF_MIME_TYPE, {
        // never rendered inline from our origin
        contentDisposition: 'attachment; filename="document.pdf"',
      });
    }

    if (!IMAGE_MIME_TYPES.has(file.mimetype)) {
      throw new InvalidShopDocumentException();
    }

    const webpBuffer = await this.convertToWebp(file.buffer);
    const key = `shop-documents/${ownerId}/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  async deleteByUrl(url: string | null | undefined): Promise<void> {
    await this.storageService.deleteByPublicUrl(url);
  }

  private async convertToWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer)
        .rotate()
        .resize({ width: 1600, withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidShopDocumentException();
    }
  }
}
