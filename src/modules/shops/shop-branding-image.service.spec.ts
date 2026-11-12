import { ShopBrandingImageService } from './shop-branding-image.service';

describe('ShopBrandingImageService ownership (P4)', () => {
  const PUBLIC = 'http://minio/mq';
  const storage = {
    extractKeyFromPublicUrl: jest.fn((url: string) =>
      url.startsWith(`${PUBLIC}/`) ? url.slice(PUBLIC.length + 1) : null,
    ),
    deleteByPublicUrl: jest.fn().mockResolvedValue(undefined),
  };
  const service = new ShopBrandingImageService(storage as never);

  beforeEach(() => jest.clearAllMocks());

  it('deletes an object under the shop own kind prefix', async () => {
    await service.deleteByUrl(`${PUBLIC}/shops/s1/qr/a.webp`, 's1', 'qr');
    expect(storage.deleteByPublicUrl).toHaveBeenCalledWith(
      `${PUBLIC}/shops/s1/qr/a.webp`,
    );
  });

  it.each([
    ['another shop public image', `${PUBLIC}/shops/s2/qr/a.webp`],
    ['same shop other kind', `${PUBLIC}/shops/s1/logo/a.webp`],
    ['buyer payment proof', `${PUBLIC}/orders/o1/payment-proof/a.webp`],
    ['rma evidence', `${PUBLIC}/rma/r1/evidence/a.webp`],
    ['path traversal', `${PUBLIC}/shops/s1/qr/../../orders/o1/a.webp`],
    ['prefix lookalike', `${PUBLIC}/shops/s1/qrx/a.webp`],
    ['foreign host', 'https://evil.example/shops/s1/qr/a.webp'],
  ])('never deletes %s', async (_n, url) => {
    await service.deleteByUrl(url, 's1', 'qr');
    expect(storage.deleteByPublicUrl).not.toHaveBeenCalled();
  });

  it('ignores null/empty previous urls', async () => {
    await service.deleteByUrl(null, 's1', 'qr');
    await service.deleteByUrl('', 's1', 'qr');
    expect(storage.deleteByPublicUrl).not.toHaveBeenCalled();
  });

  it('isOwnedUrl is true only for the shop own kind prefix', () => {
    expect(service.isOwnedUrl('s1', 'qr', `${PUBLIC}/shops/s1/qr/a.webp`)).toBe(true);
    expect(service.isOwnedUrl('s1', 'qr', `${PUBLIC}/shops/s2/qr/a.webp`)).toBe(false);
    expect(service.isOwnedUrl('s1', 'qr', `${PUBLIC}/orders/o1/a.webp`)).toBe(false);
  });
});
