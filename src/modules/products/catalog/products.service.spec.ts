import { ProductStatus } from '../../../common/constants/product-status';
import { ShopStatus } from '../../../common/constants/shop-status';
import { UserRole } from '../../../common/constants/user-role';
import {
  CategoryNotFoundException,
  ShopNotEligibleException,
  VariantSkuTakenException,
} from '../../../common/errors/domain.exceptions';
import { AuditLogger } from '../../../infra/logging/audit-logger';
import { VariantRepository } from '../../inventory/variant.repository';
import { CategoriesService } from '../categories/categories.service';
import { ProductAccessService } from '../shared/product-access.service';
import { ProductsRepository } from './products.repository';
import { ProductsService } from './products.service';

describe('ProductsService', () => {
  const access = {
    assertEligibleShop: jest.fn(),
    findOwnedProductOrFail: jest.fn(),
  };

  const productsRepository = {
    insert: jest.fn(),
    list: jest.fn(),
    findById: jest.fn(),
    save: jest.fn(),
    sumStockByProductIds: jest.fn(),
  };

  const variantRepository = {
    insert: jest.fn(),
    findByShopAndSku: jest.fn(),
    findByProductId: jest.fn(),
    findByProductIds: jest.fn(),
  };

  const categoriesService = {
    assertCategoryExists: jest.fn(),
  };

  const audit = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  const dataSource = {
    transaction: jest.fn(async (fn: (m: unknown) => Promise<unknown>) =>
      fn({}),
    ),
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
    variants: [{ sku: 'SKU-001', sellingPrice: 19.99, options: { color: 'black' } }],
  };

  const baseProduct = {
    id: 'prod-1',
    shopId: 'shop-1',
    title: 'Wireless Mouse',
    description: 'Ergonomic mouse',
    categoryId: 'cat-electronics',
    images: [] as string[],
    attributes: null,
    status: ProductStatus.PENDING,
    rejectionReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const baseVariant = {
    id: 'var-1',
    shopId: 'shop-1',
    productId: 'prod-1',
    sku: 'SKU-001',
    sellingPrice: '19.99',
    availableStock: 0,
    options: { color: 'black' },
    images: [] as string[],
    costPrice: null,
    isEnrollmentPackage: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    service = new ProductsService(
      access as unknown as ProductAccessService,
      productsRepository as unknown as ProductsRepository,
      variantRepository as unknown as VariantRepository,
      { sumByVariantIds: jest.fn().mockResolvedValue(new Map()) } as any,
      categoriesService as unknown as CategoriesService,
      audit as unknown as AuditLogger,
      dataSource as never,
    );
    access.assertEligibleShop.mockResolvedValue(eligibleShop);
    access.findOwnedProductOrFail.mockResolvedValue({ ...baseProduct });
    variantRepository.findByProductId.mockResolvedValue([baseVariant]);
    productsRepository.sumStockByProductIds.mockResolvedValue(
      new Map([['prod-1', 0]]),
    );
  });

  it('creates product with variants as PENDING', async () => {
    categoriesService.assertCategoryExists.mockResolvedValue({
      id: 'cat-electronics',
    });
    variantRepository.findByShopAndSku.mockResolvedValue(null);
    productsRepository.insert.mockResolvedValue(baseProduct);
    variantRepository.insert.mockResolvedValue(baseVariant);

    const result = await service.create(
      'user-1',
      [UserRole.SELLER],
      createInput,
    );

    expect(productsRepository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        shopId: 'shop-1',
        images: [],
      }),
      expect.anything(),
    );
    expect(variantRepository.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        sku: 'SKU-001',
        productId: 'prod-1',
        sellingPrice: '19.99',
        availableStock: 0,
      }),
      expect.anything(),
    );
    expect(result.data.status).toBe(ProductStatus.PENDING);
    expect(result.data.variants).toHaveLength(1);
    expect(result.data.variants[0].sku).toBe('SKU-001');
  });

  it('blocks create when shop is not eligible', async () => {
    access.assertEligibleShop.mockRejectedValue(new ShopNotEligibleException());

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(ShopNotEligibleException);
    expect(productsRepository.insert).not.toHaveBeenCalled();
  });

  it('blocks create when category is invalid', async () => {
    categoriesService.assertCategoryExists.mockRejectedValue(
      new CategoryNotFoundException(),
    );

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(CategoryNotFoundException);
  });

  it('blocks create when sku already exists in shop', async () => {
    categoriesService.assertCategoryExists.mockResolvedValue({
      id: 'cat-electronics',
    });
    variantRepository.findByShopAndSku.mockResolvedValue({ id: 'other' });

    await expect(
      service.create('user-1', [UserRole.SELLER], createInput),
    ).rejects.toBeInstanceOf(VariantSkuTakenException);
    expect(productsRepository.insert).not.toHaveBeenCalled();
  });

  it('moves REJECTED product to PENDING when sensitive field changes', async () => {
    access.findOwnedProductOrFail.mockResolvedValue({
      ...baseProduct,
      status: ProductStatus.REJECTED,
      rejectionReason: 'Bad images',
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

  it('hides owned product', async () => {
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.hide('user-1', [UserRole.SELLER], 'prod-1');
    expect(result.data.status).toBe(ProductStatus.HIDDEN);
  });

  it('unhides HIDDEN product back to PENDING', async () => {
    access.findOwnedProductOrFail.mockResolvedValue({
      ...baseProduct,
      status: ProductStatus.HIDDEN,
    });
    productsRepository.save.mockImplementation(async (product) => product);

    const result = await service.unhide('user-1', [UserRole.SELLER], 'prod-1');
    expect(result.data.status).toBe(ProductStatus.PENDING);
  });
});
