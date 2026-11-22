import {
  centsBigIntToString,
  parseDecimalToCentsBigInt,
} from '../../../common/money/money.util';
import { Variant } from '../../inventory/entities/variant.entity';
import { Product } from '../entities/product.entity';

export function toPriceString(price: number | string): string {
  return centsBigIntToString(parseDecimalToCentsBigInt(price, 2), 2);
}

export function toVariantView(v: Variant, stockInfo?: { available: number; reserved: number }) {
  return {
    id: v.id,
    productId: v.productId,
    shopId: v.shopId,
    sku: v.sku,
    sellingPrice: Number(v.sellingPrice),
    availableStock: stockInfo?.available ?? 0,
    reservedStock: stockInfo?.reserved ?? 0,
    options: v.options,
    images: v.images ?? [],
    isEnrollmentPackage: v.isEnrollmentPackage,
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

export function toProductView(
  product: Product,
  variants: Variant[] = [],
  stock?: number,
  stockMap?: Map<string, { available: number; reserved: number }>,
) {
  const resolvedStock =
    stock ?? (stockMap
      ? [...stockMap.values()].reduce((sum, s) => sum + s.available, 0)
      : 0);
  const prices = variants.map((v) => Number(v.sellingPrice));
  const minPrice = prices.length > 0 ? Math.min(...prices) : 0;
  const maxPrice = prices.length > 0 ? Math.max(...prices) : 0;

  return {
    id: product.id,
    shopId: product.shopId,
    title: product.title,
    description: product.description,
    categoryId: product.categoryId,
    /** Lowest sell price across variants (card / list convenience). */
    price: minPrice,
    minPrice,
    maxPrice,
    stock: resolvedStock,
    images: product.images ?? [],
    attributes: product.attributes,
    status: product.status,
    rejectionReason: product.rejectionReason,
    countryCodes: product.countryCodes ?? ['VN'],
    variants: variants.map((v) =>
      toVariantView(v, stockMap?.get(v.id)),
    ),
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

export function groupVariantsByProductId(
  variants: Variant[],
): Map<string, Variant[]> {
  const map = new Map<string, Variant[]>();
  for (const v of variants) {
    const list = map.get(v.productId) ?? [];
    list.push(v);
    map.set(v.productId, list);
  }
  return map;
}

export function toPublicVariantView(v: Variant, stockInfo?: { available: number; reserved: number }) {
  return {
    id: v.id,
    productId: v.productId,
    sku: v.sku,
    sellingPrice: Number(v.sellingPrice),
    availableStock: stockInfo?.available ?? 0,
    options: v.options,
    images: v.images ?? [],
    isEnrollmentPackage: v.isEnrollmentPackage,
  };
}

/** Customer-facing PDP payload (no rejectionReason or internal status). */
export function toPublicProductDetail(
  product: Product,
  variants: Variant[] = [],
  stock?: number,
  stockMap?: Map<string, { available: number; reserved: number }>,
) {
  const resolvedStock =
    stock ?? (stockMap
      ? [...stockMap.values()].reduce((sum, s) => sum + s.available, 0)
      : 0);
  const prices = variants.map((v) => Number(v.sellingPrice));
  const minPrice = prices.length > 0 ? Math.min(...prices) : 0;
  const maxPrice = prices.length > 0 ? Math.max(...prices) : 0;

  return {
    id: product.id,
    shopId: product.shopId,
    title: product.title,
    description: product.description,
    categoryId: product.categoryId,
    price: minPrice,
    minPrice,
    maxPrice,
    stock: resolvedStock,
    images: product.images ?? [],
    attributes: product.attributes,
    countryCodes: product.countryCodes ?? ['VN'],
    variants: variants.map((v) => toPublicVariantView(v, stockMap?.get(v.id))),
    ratingAvg: Number(product.ratingAvg ?? 0),
    reviewCount: product.reviewCount ?? 0,
    createdAt: product.createdAt,
    updatedAt: product.updatedAt,
  };
}

export function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
