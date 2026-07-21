import { Injectable } from '@nestjs/common';
import sharp from 'sharp';
import { InvalidAvatarException } from '../../common/errors/domain.exceptions';

const ALLOWED_INPUT_MIME = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

@Injectable()
export class AvatarImageService {
  async toWebp(buffer: Buffer, mimeType?: string): Promise<Buffer> {
    if (mimeType && !ALLOWED_INPUT_MIME.has(mimeType)) {
      throw new InvalidAvatarException();
    }

    try {
      return await sharp(buffer, { animated: false })
        .rotate()
        .resize({
          width: 512,
          height: 512,
          fit: 'cover',
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw new InvalidAvatarException();
    }
  }
}
