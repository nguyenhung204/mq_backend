import { ProductStatus } from '../../common/constants/product-status';
import { ShopStatus } from '../../common/constants/shop-status';
import { UserRole } from '../../common/constants/user-role';
import {
  CategoryNotFoundException,
  ProductSkuTakenException,
  ShopNotEligibleException,
} from '../../common/errors/domain.exceptions';
import { CategoriesService } from './categories.service';
import { ProductsRepository } from './products.repository';
import { ProductsService } from './products.service';
import { ShopsRepository } from '../shops/shops.repository';
import { AuditLogger } from '../../infra/logging/audit-logger';

describe('ProductsService', () => {
  const productsRepository = {
    insert: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    findByShopAndSku: jest.fn(),
    save: jest.fn(),
  };

  const shopsRepository = {
    findByOwnerId: jest.fn(),
  };

  const categoriesService = {
    assertCategoryExists: jest.fn(),
  };

  const audit = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  let service: ProductsService;

  const eligibleShop = {
    id: 'shop-1',
    ownerId: 'user-1',
    status: ShopStatus.APPROVED,
    isSuspended: false,
  };

  const createInput = {
    title: 'Wireless Mouse',
    description: 'Ergonomic mouse',
    categoryId: 'cat-electronics',
    price: 19.99,
    stock: 10,
    images: ['https://cdn.example.com/mouse.jpg'],
    sku: 'SKU-001',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ProductsService(
      productsRepository as unknown as ProductsRepository,
      shopsRepository as unknown as ShopsRepository,
      categoriesService as unknown as CategoriesService,
      audit as unknown as AuditLogger,
    );
  });

  it('creates product as PENDING when shop is eligible', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    categoriesService.assertCategoryExists.mockResolvedValue({
      id: 'cat-electronics',
    });
    productsRepository.findByShopAndSku.mockResolvedValue(null);
    productsRepository.insert.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      ...createInput,
      price: '19.99',
      sku: 'SKU-001',
      attributes: null,
      status: ProductStatus.PENDING,
      rejectionReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const result = await service.create(
      'user-1',
      [UserRole.SELLER],
      createInput,
    );

    expect(productsRepository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: 'shop-1',
        price: '19.99',
        sku: 'SKU-001',
      }),
    );
    expect(result.data.status).toBe(ProductStatus.PENDING);
    expect(result.data.sku).toBe('SKU-001');
  });

  it('blocks create when shop is not approved', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue({
      ...eligibleShop,
      status: ShopStatus.PENDING,
    });

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(ShopNotEligibleException);
    expect(productsRepository.insert).not.toHaveBeenCalled();
  });

  it('blocks create when category is invalid', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    categoriesService.assertCategoryExists.mockRejectedValue(
      new CategoryNotFoundException(),
    );

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(CategoryNotFoundException);
    expect(productsRepository.insert).not.toHaveBeenCalled();
  });

  it('blocks create when sku already exists in shop', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    categoriesService.assertCategoryExists.mockResolvedValue({
      id: 'cat-electronics',
    });
    productsRepository.findByShopAndSku.mockResolvedValue({
      id: 'other-prod',
    });

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(ProductSkuTakenException);
    expect(productsRepository.insert).not.toHaveBeenCalled();
  });
});
