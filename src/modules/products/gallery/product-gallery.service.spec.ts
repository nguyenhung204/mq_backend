import { UserRole } from '../../../common/constants/user-role';
import { ProductGalleryService } from './product-gallery.service';

describe('ProductGalleryService', () => {
  it('a change made while the images upload is not overwritten', async () => {
    let row = { id: 'p1', title: 'before', status: 'APPROVED', images: ['a'] };
    const save = jest.fn(async (p) => p);
    const service = new ProductGalleryService(
      { assertEligibleShop: async () => ({ id: 's1' }), findOwnedProductOrFail: async () => ({ ...row }) } as never,
      { save, sumStockByProductIds: async () => new Map() } as never,
      { findByProductId: async () => [] } as never,
      { sumByVariantIds: async () => new Map() } as never,
      {
        uploadMany: async () => {
          // an admin hides the product while the files are still on their way
          row = { ...row, status: 'HIDDEN' };
          return ['b'];
        },
      } as never,
      { info: jest.fn() } as never,
    );

    await service.uploadProductImages('u1', [UserRole.SELLER], 'p1', []);

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ status: 'HIDDEN', images: ['a', 'b'] }));
  });
});
