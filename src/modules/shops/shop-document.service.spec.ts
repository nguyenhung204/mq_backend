import { InvalidShopDocumentException } from '../../common/errors/domain.exceptions';
import { ShopDocumentService } from './shop-document.service';

const file = (buffer: Buffer, mimetype: string) =>
  ({ buffer, size: buffer.length, mimetype }) as Express.Multer.File;

describe('ShopDocumentService PDF validation (N8)', () => {
  const storage = { uploadObject: jest.fn() };
  const service = new ShopDocumentService(storage as never);

  beforeEach(() => {
    storage.uploadObject.mockReset().mockResolvedValue('https://cdn/x.pdf');
  });

  it('accepts a real PDF and stores it as an attachment', async () => {
    const pdf = Buffer.from('%PDF-1.7\n1 0 obj\n');
    await expect(service.upload('owner-1', file(pdf, 'application/pdf'))).resolves.toBe(
      'https://cdn/x.pdf',
    );
    const [key, body, type, opts] = storage.uploadObject.mock.calls[0];
    expect(key).toMatch(/^shop-documents\/owner-1\/.+\.pdf$/);
    expect(body).toBe(pdf);
    expect(type).toBe('application/pdf');
    expect(opts.contentDisposition).toMatch(/^attachment/);
  });

  it.each([
    ['html declared as pdf', Buffer.from('<html><script>alert(1)</script></html>')],
    ['exe declared as pdf', Buffer.from('MZ\x90\x00')],
    ['leading junk before magic', Buffer.from(' %PDF-1.4')],
    ['too short', Buffer.from('%PDF')],
  ])('rejects %s', async (_n, buf) => {
    await expect(service.upload('o', file(buf, 'application/pdf'))).rejects.toBeInstanceOf(
      InvalidShopDocumentException,
    );
    expect(storage.uploadObject).not.toHaveBeenCalled();
  });
});
