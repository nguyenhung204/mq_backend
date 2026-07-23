import { ProductStatus } from '../../../common/constants/product-status';
import { ProductNotFoundException } from '../../../common/errors/domain.exceptions';
import { VariantRepository } from '../../inventory/variant.repository';
import { ListingService } from './listing.service';
import { ProductDisplayMode } from './listing.constants';
import { ProductsRepository } from '../catalog/products.repository';

describe('ListingService', () => {
  const productsRepository = {
    listPublic: jest.fn(),
    sumStockByProductIds: jest.fn(),
    priceRangeByProductIds: jest.fn(),
    findPublicById: jest.fn(),
  };

  const variantRepository = {
    findByProductId: jest.fn(),
  };

  let service: ListingService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ListingService(
      productsRepository as unknown as ProductsRepository,
      variantRepository as unknown as VariantRepository,
    );
  });

  it('returns NORMAL display mode when stock > 0', async () => {
    productsRepository.listPublic.mockResolvedValue({
      items: [
        {
          id: 'prod-1',
          title: 'Mouse',
          images: ['https://cdn.example.com/a.jpg'],
          status: ProductStatus.ACTIVE,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    productsRepository.sumStockByProductIds.mockResolvedValue(
      new Map([['prod-1', 3]]),
    );
    productsRepository.priceRangeByProductIds.mockResolvedValue(
      new Map([['prod-1', { minPrice: 19.99, maxPrice: 19.99 }]]),
    );

    const result = await service.list({ page: 1, pageSize: 20 });
    expect(result.data.items[0].displayMode).toBe(ProductDisplayMode.NORMAL);
    expect(result.data.items[0].stock).toBe(3);
    expect(result.data.items[0].price).toBe(19.99);
    expect(result.data.items[0].minPrice).toBe(19.99);
    expect(result.data.items[0].maxPrice).toBe(19.99);
    expect(result.data.items[0].watermarkText).toBeNull();
  });

  it('returns watermark when aggregated stock is 0', async () => {
    productsRepository.listPublic.mockResolvedValue({
      items: [
        {
          id: 'prod-2',
          title: 'Keyboard',
          images: ['https://cdn.example.com/b.jpg'],
          status: ProductStatus.ACTIVE,
        },
      ],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    productsRepository.sumStockByProductIds.mockResolvedValue(
      new Map([['prod-2', 0]]),
    );
    productsRepository.priceRangeByProductIds.mockResolvedValue(
      new Map([['prod-2', { minPrice: 49, maxPrice: 59 }]]),
    );

    const result = await service.list({ page: 1, pageSize: 20 });
    expect(result.data.items[0].displayMode).toBe(
      ProductDisplayMode.OUT_OF_STOCK_WATERMARK,
    );
    expect(result.data.items[0].price).toBe(49);
    expect(result.data.items[0].minPrice).toBe(49);
    expect(result.data.items[0].maxPrice).toBe(59);
    expect(result.data.items[0].watermarkText).toEqual({
      vi: 'hết hàng',
      zh: '補貨中',
      en: 'restocking',
    });
  });

  it('returns public PDP with variants', async () => {
    productsRepository.findPublicById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Tee',
      description: 'Cotton',
      categoryId: 'cat-fashion',
      images: ['https://cdn.example.com/tee.webp'],
      attributes: { material: 'cotton' },
      status: ProductStatus.ACTIVE,
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-02'),
    });
    variantRepository.findByProductId.mockResolvedValue([
      {
        id: 'var-1',
        productId: 'prod-1',
        shopId: 'shop-1',
        sku: 'TEE-M',
        sellingPrice: '15.50',
        availableStock: 4,
        options: { size: 'M' },
        images: [],
        costPrice: '8.00',
        isEnrollmentPackage: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ]);
    productsRepository.sumStockByProductIds.mockResolvedValue(
      new Map([['prod-1', 4]]),
    );

    const result = await service.getById('prod-1');
    expect(result.data.title).toBe('Tee');
    expect(result.data.price).toBe(15.5);
    expect(result.data.variants).toHaveLength(1);
    expect(result.data.variants[0].sku).toBe('TEE-M');
    expect(result.data.variants[0]).not.toHaveProperty('costPrice');
    expect(result.data.variants[0].sellingPrice).toBe(15.5);
    expect(result.data).not.toHaveProperty('rejectionReason');
  });

  it('throws when product is not publicly visible', async () => {
    productsRepository.findPublicById.mockResolvedValue(null);
    await expect(service.getById('missing')).rejects.toBeInstanceOf(
      ProductNotFoundException,
    );
  });
});
