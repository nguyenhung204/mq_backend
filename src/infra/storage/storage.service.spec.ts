import { StorageService } from './storage.service';

describe('StorageService presign policy (P13)', () => {
  const PUBLIC = 'http://minio/mq';
  const config = {
    get: (k: string) =>
      ({
        'storage.endpoint': 'http://minio',
        'storage.publicUrl': PUBLIC,
        'storage.region': 'us-east-1',
        'storage.forcePathStyle': true,
      })[k],
    getOrThrow: (k: string) =>
      ({
        'storage.bucket': 'mq',
        'storage.accessKey': 'k',
        'storage.secretKey': 's',
      })[k],
  };
  const logger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
  const service = new StorageService(config as never, logger as never);
  const signed = jest
    .spyOn(service, 'getSignedGetUrl')
    .mockImplementation(async (key: string) => `SIGNED:${key}`);
  const url = `${PUBLIC}/orders/o1/payment-proof/a.webp`;

  beforeEach(() => signed.mockClear());

  it('signs a private key when no policy is given', async () => {
    await expect(service.signIfPrivateUrl(url)).resolves.toBe(
      'SIGNED:orders/o1/payment-proof/a.webp',
    );
  });

  it('returns the url unsigned when canSign rejects the key', async () => {
    const canSign = jest.fn(() => false);
    await expect(service.signIfPrivateUrl(url, canSign)).resolves.toBe(url);
    expect(canSign).toHaveBeenCalledWith('orders/o1/payment-proof/a.webp');
    expect(signed).not.toHaveBeenCalled();
  });

  it('never consults canSign for public keys', async () => {
    const canSign = jest.fn(() => true);
    const pub = `${PUBLIC}/shops/s1/logo/a.webp`;
    await expect(service.signIfPrivateUrl(pub, canSign)).resolves.toBe(pub);
    expect(canSign).not.toHaveBeenCalled();
  });

  it('signPrivateUrlsIn threads the policy through nested objects and arrays', async () => {
    const out = await service.signPrivateUrlsIn(
      { a: [url, { b: `${PUBLIC}/rma/r1/e/a.webp` }], c: 'text' },
      (key) => key.startsWith('rma/'),
    );
    expect(out).toEqual({
      a: [url, { b: 'SIGNED:rma/r1/e/a.webp' }],
      c: 'text',
    });
  });
});
