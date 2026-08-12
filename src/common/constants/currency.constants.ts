/** Ledger / settlement currency — all stored amounts are in TWD. */
export const LEDGER_CURRENCY_TWD = 'TWD';

/** Currencies supported for buyer-facing display (via FX from TWD). */
export const SUPPORTED_DISPLAY_CURRENCIES = [
  'TWD',
  'MYR',
  'VND',
  'SGD',
  'USD',
] as const;

export type DisplayCurrency = (typeof SUPPORTED_DISPLAY_CURRENCIES)[number];

export const FX_BASE_CURRENCY = LEDGER_CURRENCY_TWD;

export const FX_QUOTE_CURRENCIES = ['MYR', 'VND', 'SGD', 'USD'] as const;

export type FxQuoteCurrency = (typeof FX_QUOTE_CURRENCIES)[number];

export type FxRateSource = 'seed' | 'manual' | 'api';

/** Mid-market snapshot ~ Aug 2026 — admin should verify before go-live. */
export const FX_SEED_RATES: Record<FxQuoteCurrency, number> = {
  MYR: 0.1269,
  SGD: 0.0398,
  VND: 814.09,
  USD: 0.031,
};

export const FX_SEED_NOTE =
  'Mid-market estimate ~Aug 2026; update via Admin FX before go-live';

/** All seed rates including base TWD = 1 (1 TWD = rate quote units). */
export function buildFxSeedRateRows(): Array<{ quote: string; rate: number }> {
  return [
    { quote: FX_BASE_CURRENCY, rate: 1 },
    ...FX_QUOTE_CURRENCIES.map((quote) => ({
      quote,
      rate: FX_SEED_RATES[quote],
    })),
  ];
}
