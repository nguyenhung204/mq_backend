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

  const productImageService = {
    uploadMany: jest.fn(),
    deleteRemoved: jest.fn(),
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
      productImageService as unknown as import('./product-image.service').ProductImageService,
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

  it('moves REJECTED product to PENDING when sensitive field changes', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productsRepository.findById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Old title',
      description: 'desc',
      categoryId: 'cat-electronics',
      price: '19.99',
      stock: 5,
      sku: 'SKU-001',
      images: ['https://cdn.example.com/a.jpg'],
      attributes: null,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Bad images',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.update(
      'user-1',
      [UserRole.SELLER],
      'prod-1',
      { title: 'New title' },
    );

    expect(result.data.status).toBe(ProductStatus.PENDING);
    expect(result.data.rejectionReason).toBeNull();
  });

  it('does not change status when only stock updates on REJECTED', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productsRepository.findById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Old title',
      description: 'desc',
      categoryId: 'cat-electronics',
      price: '19.99',
      stock: 5,
      sku: 'SKU-001',
      images: ['https://cdn.example.com/a.jpg'],
      attributes: null,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Bad images',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.update(
      'user-1',
      [UserRole.SELLER],
      'prod-1',
      { stock: 20 },
    );

    expect(result.data.status).toBe(ProductStatus.REJECTED);
    expect(result.data.stock).toBe(20);
    expect(result.data.rejectionReason).toBe('Bad images');
  });

  it('hides owned product', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productsRepository.findById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Title',
      description: 'desc',
      categoryId: 'cat-electronics',
      price: '19.99',
      stock: 5,
      sku: null,
      images: ['https://cdn.example.com/a.jpg'],
      attributes: null,
      status: ProductStatus.PENDING,
      rejectionReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.hide('user-1', [UserRole.SELLER], 'prod-1');
    expect(result.data.status).toBe(ProductStatus.HIDDEN);
  });

  it('unhides HIDDEN product back to PENDING', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productsRepository.findById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Title',
      description: 'desc',
      categoryId: 'cat-electronics',
      price: '19.99',
      stock: 5,
      sku: null,
      images: ['https://cdn.example.com/a.jpg'],
      attributes: null,
      status: ProductStatus.HIDDEN,
      rejectionReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.unhide('user-1', [UserRole.SELLER], 'prod-1');
    expect(result.data.status).toBe(ProductStatus.PENDING);
  });

  it('uploads images for eligible shop', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productImageService.uploadMany.mockResolvedValue([
      'https://cdn.example.com/new.webp',
    ]);

    const result = await service.uploadImages('user-1', [UserRole.SELLER], [
      { buffer: Buffer.from('x'), size: 10, mimetype: 'image/png' },
    ] as Express.Multer.File[]);

    expect(productImageService.uploadMany).toHaveBeenCalledWith(
      'shop-1',
      expect.any(Array),
    );
    expect(result.data.urls).toEqual(['https://cdn.example.com/new.webp']);
  });

  it('deletes removed MinIO images on update', async () => {
    shopsRepository.findByOwnerId.mockResolvedValue(eligibleShop);
    productsRepository.findById.mockResolvedValue({
      id: 'prod-1',
      shopId: 'shop-1',
      title: 'Title',
      description: 'desc',
      categoryId: 'cat-electronics',
      price: '19.99',
      stock: 5,
      sku: null,
      images: ['https://cdn.example.com/old.webp'],
      attributes: null,
      status: ProductStatus.ACTIVE,
      rejectionReason: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    productsRepository.save.mockImplementation(async (product) => product);
    productImageService.deleteRemoved.mockResolvedValue(undefined);

    await service.update('user-1', [UserRole.SELLER], 'prod-1', {
      images: ['https://cdn.example.com/new.webp'],
    });

    expect(productImageService.deleteRemoved).toHaveBeenCalledWith(
      ['https://cdn.example.com/old.webp'],
      ['https://cdn.example.com/new.webp'],
    );
  });
});
