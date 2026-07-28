/**
 * Banner locale codes for marketplace content.
 * - VI / EN / TW: language-specific banners (public query `?lang=`)
 * - ALL: global banner — included for every public language
 */
export enum BannerLang {
  VI = 'VI',
  EN = 'EN',
  TW = 'TW',
  ALL = 'ALL',
}

/** Locales FE may pass to GET /banners (not ALL). */
export const PUBLIC_BANNER_LANGS: BannerLang[] = [
  BannerLang.VI,
  BannerLang.EN,
  BannerLang.TW,
];

/** All stored lang values (admin create/update/list + cache invalidation keys for public). */
export const BANNER_LANGS: BannerLang[] = Object.values(BannerLang);

export function isPublicBannerLang(lang: BannerLang): boolean {
  return PUBLIC_BANNER_LANGS.includes(lang);
}
