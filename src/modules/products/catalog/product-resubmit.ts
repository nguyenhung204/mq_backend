import { ProductStatus } from '../../../common/constants/product-status';
import { Product } from '../entities/product.entity';

/**
 * If product is REJECTED and sensitive data changed, send it back to PENDING review.
 * Mutates `product` in place. Returns true when status was changed.
 */
export function resubmitIfRejected(
  product: Product,
  sensitiveChanged: boolean,
): boolean {
  if (!sensitiveChanged || product.status !== ProductStatus.REJECTED) {
    return false;
  }
  product.status = ProductStatus.PENDING;
  product.rejectionReason = null;
  return true;
}
