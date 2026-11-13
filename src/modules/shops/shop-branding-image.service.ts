import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  InvalidShopImageException,
  ShopImageTooLargeException,
} from '../../common/errors/domain.exceptions';
import { StorageService } from '../../infra/storage/storage.service';
import {
  SHOP_BANNER_HEIGHT,
  SHOP_BANNER_WIDTH,
  SHOP_BRANDING_MAX_BYTES,
  SHOP_LOGO_SIZE,
  SHOP_QR_MAX_SIZE,
} from './shop.constants';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export type ShopBrandingKind = 'logo' | 'banner' | 'qr';

@Injectable()
export class ShopBrandingImageService {
  constructor(private readonly storageService: StorageService) {}

  async upload(
    shopId: string,
    kind: ShopBrandingKind,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidShopImageException(`${kind} file is required`);
    }
    if (file.size > SHOP_BRANDING_MAX_BYTES) {
      throw new ShopImageTooLargeException(SHOP_BRANDING_MAX_BYTES);
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidShopImageException();
    }

    const webpBuffer =
      kind === 'logo'
        ? await this.toLogoWebp(file.buffer)
        : kind === 'banner'
          ? await this.toBannerWebp(file.buffer)
          : await this.toQrWebp(file.buffer);

    const key = `shops/${shopId}/${kind}/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  /** True when `url` points at an object under this shop's own `kind` prefix. */
  isOwnedUrl(shopId: string, kind: ShopBrandingKind, url: string): boolean {
    const key = this.storageService.extractKeyFromPublicUrl(url);
    return (
      key !== null &&
      !key.includes('..') &&
      key.startsWith(`shops/${shopId}/${kind}/`)
    );
  }

  /**
   * P4: deletes only objects under the shop's own `shops/{shopId}/{kind}/`
   * prefix. A foreign or private URL stored in a seller-controlled field is
   * ignored, never deleted.
   */
  async deleteByUrl(
    url: string | null | undefined,
    shopId: string,
    kind: ShopBrandingKind,
  ): Promise<void> {
    if (!url || !this.isOwnedUrl(shopId, kind, url)) return;
    await this.storageService.deleteByPublicUrl(url);
  }

  private async toLogoWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: SHOP_LOGO_SIZE,
          height: SHOP_LOGO_SIZE,
          fit: 'cover',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidShopImageException();
    }
  }

  private async toBannerWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: SHOP_BANNER_WIDTH,
          height: SHOP_BANNER_HEIGHT,
          fit: 'cover',
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidShopImageException();
    }
  }

  /** Contain + white pad + lossless WebP so payment QR stays scannable. */
  private async toQrWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: SHOP_QR_MAX_SIZE,
          height: SHOP_QR_MAX_SIZE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .flatten({ background: '#ffffff' })
        .webp({ lossless: true })
        .toBuffer();
    } catch {
      throw new InvalidShopImageException();
    }
  }
}
