import { ProductStatus } from '../../common/constants/product-status';
import { ListingService } from './listing.service';
import { ProductDisplayMode } from './listing.constants';
import { ProductsRepository } from './products.repository';

describe('ListingService', () => {
  const productsRepository = {
    listPublic: jest.fn(),
  };

  let service: ListingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListingService(
      productsRepository as unknown as ProductsRepository,
    );
  });

  it('returns NORMAL display mode when stock > 0', async () => {
    productsRepository.listPublic.mockResolvedValue({
      items: [
        {
          id: 'prod-1',
          title: 'Mouse',
          price: '19.99',
          images: ['https://cdn.example.com/a.jpg'],
          stock: 3,
          status: ProductStatus.ACTIVE,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const result = await service.list({ page: 1, pageSize: 20 });
    expect(result.data.items[0].displayMode).toBe(ProductDisplayMode.NORMAL);
    expect(result.data.items[0].watermarkText).toBeNull();
  });

  it('returns watermark when stock is 0', async () => {
    productsRepository.listPublic.mockResolvedValue({
      items: [
        {
          id: 'prod-2',
          title: 'Keyboard',
          price: '49.00',
          images: ['https://cdn.example.com/b.jpg'],
          stock: 0,
          status: ProductStatus.ACTIVE,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });

    const result = await service.list({ page: 1, pageSize: 20 });
    expect(result.data.items[0].displayMode).toBe(
      ProductDisplayMode.OUT_OF_STOCK_WATERMARK,
    );
    expect(result.data.items[0].watermarkText).toEqual({
      vi: 'hết hàng',
      zh: '補貨中',
      en: 'restocking',
    });
  });
});
