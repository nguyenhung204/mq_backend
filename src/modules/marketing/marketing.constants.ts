export const BANNER_IMAGE_FIELD = 'image';
export const BANNER_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const BANNER_IMAGE_WIDTH = 1600;
export const BANNER_IMAGE_HEIGHT = 600;

export const MEDIA_ASSET_FIELD = 'file';
export const MEDIA_ASSET_MAX_BYTES = 20 * 1024 * 1024;

/** Public banners cache TTL (seconds). */
export const BANNERS_CACHE_TTL_SECONDS = 300;

/** Cron batch size when marking promotions EXPIRED. */
export const PROMO_EXPIRY_BATCH_SIZE = 100;
