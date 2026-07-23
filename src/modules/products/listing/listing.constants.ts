export enum ProductDisplayMode {
  NORMAL = 'NORMAL',
  OUT_OF_STOCK_WATERMARK = 'OUT_OF_STOCK_WATERMARK',
}

export const OUT_OF_STOCK_WATERMARK_TEXT = {
  vi: 'hết hàng',
  zh: '補貨中',
  en: 'restocking',
} as const;
