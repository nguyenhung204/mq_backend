import { AvatarImageService } from './avatar-image.service';
import { InvalidAvatarException } from '../../common/errors/domain.exceptions';

describe('AvatarImageService', () => {
  const service = new AvatarImageService();

  it('rejects unsupported mime types', async () => {
    await expect(
      service.toWebp(Buffer.from('not-an-image'), 'application/pdf'),
    ).rejects.toBeInstanceOf(InvalidAvatarException);
  });

  it('rejects invalid image buffers', async () => {
    await expect(
      service.toWebp(Buffer.from('not-an-image'), 'image/png'),
    ).rejects.toBeInstanceOf(InvalidAvatarException);
  });
});
