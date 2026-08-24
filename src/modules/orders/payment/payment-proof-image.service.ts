import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import sharp from 'sharp';
import {
  PAYMENT_PROOF_MAX_BYTES,
  PAYMENT_PROOF_MAX_WIDTH,
} from '../../../common/constants/order.constants';
import {
  InvalidPaymentProofException,
  PaymentProofTooLargeException,
} from '../../../common/errors/domain.exceptions';
import { StorageService } from '../../../infra/storage/storage.service';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class PaymentProofImageService {
  constructor(private readonly storageService: StorageService) {}

  async upload(
    orderId: string,
    file: Express.Multer.File | undefined,
  ): Promise<string> {
    if (!file?.buffer?.length) {
      throw new InvalidPaymentProofException('Payment proof image is required');
    }
    if (file.size > PAYMENT_PROOF_MAX_BYTES) {
      throw new PaymentProofTooLargeException();
    }
    if (file.mimetype && !ALLOWED_INPUT_MIME.has(file.mimetype)) {
      throw new InvalidPaymentProofException();
    }

    const webpBuffer = await this.toWebp(file.buffer);
    const key = `orders/${orderId}/payment-proof/${randomUUID()}.webp`;
    return this.storageService.uploadObject(key, webpBuffer, 'image/webp');
  }

  async deleteByUrl(url: string | null | undefined): Promise<void> {
    await this.tryDeleteByUrl(url);
  }

  async tryDeleteByUrl(url: string | null | undefined): Promise<boolean> {
    return this.storageService.tryDeleteByPublicUrl(url);
  }

  private async toWebp(buffer: Buffer): Promise<Buffer> {
    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: PAYMENT_PROOF_MAX_WIDTH,
          withoutEnlargement: true,
        })
        .webp({ quality: 85 })
        .toBuffer();
    } catch {
      throw new InvalidPaymentProofException();
    }
  }
}
