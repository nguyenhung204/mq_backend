/**
 * Typed registry of admin-editable system settings (CR 11/11, R2a).
 *
 * Every key that can be stored in `system_settings` is declared here with its
 * schema (integer range, nullable), its default and a description. Adding a
 * setting = adding one entry; the service, the validation, the API listing and
 * the history all follow from the registry. Unknown keys are rejected.
 */
export interface IntSettingDef {
  kind: 'int';
  /** Inclusive bounds. */
  min: number;
  max: number;
  /** Whether `null` is an accepted stored value. */
  nullable: boolean;
  /** Value used while nothing is stored. */
  default: number | null;
  description: string;
  /** Human meaning of null (shown to admins), when nullable. */
  nullMeaning?: string;
}

/** C1-8: on/off switch. */
export interface BoolSettingDef {
  kind: 'bool';
  nullable: false;
  default: boolean;
  description: string;
}

/** C1-8: a fixed-point number with at most `decimals` decimals (e.g. a percentage). Stored as a JSON number. */
export interface DecimalSettingDef {
  kind: 'decimal';
  /** Inclusive bounds. */
  min: number;
  max: number;
  decimals: number;
  nullable: false;
  default: number;
  description: string;
}

export type SettingDef = IntSettingDef | BoolSettingDef | DecimalSettingDef;
export type SettingValue = number | boolean | null;

export const SETTING_DEFS = {
  dividendEditWindowDays: {
    kind: 'int',
    min: 0,
    max: 365,
    nullable: true,
    default: null,
    description:
      'XX: days after a quarter ends during which dividend slot allocations of that quarter can still be edited. The quarter locks at 00:01 (Asia/Taipei) of the day T+XX+1 after the quarter end.',
    nullMeaning:
      'Not configured by the client: treated as 0, i.e. the quarter locks at 00:01 of the day right after it ends.',
  },
  proofStaleAutoCancelDays: {
    kind: 'int',
    min: 1,
    max: 365,
    nullable: true,
    default: null,
    description:
      'XX: a PENDING order whose payment proof (bill) has been unhandled by the seller for this many days is cancelled automatically.',
    nullMeaning: 'Auto-cancel is disabled (reminders still run).',
  },
  maxSlotsPerAccount: {
    kind: 'int',
    min: 1,
    max: 1_000_000,
    nullable: true,
    // C1-6 (client D1): 100 slots per account unless a SUPER_ADMIN changes it. A stored
    // null (set explicitly) still means no cap; the cap binds NEW writes only.
    default: 100,
    description: 'Maximum dividend slots one account may hold (default 100). Each account counts on its own, a sub-account like any other (client D1).',
    nullMeaning: 'No cap.',
  },
  maxTotalSlots: {
    kind: 'int',
    min: 1,
    max: 1_000_000,
    nullable: true,
    default: null,
    description: 'Maximum dividend slots across all accounts.',
    nullMeaning: 'No cap.',
  },
  refundOverdueDays: {
    kind: 'int',
    min: 1,
    max: 3650,
    nullable: true,
    default: null,
    description:
      'C2-2: a refund case that is not CLOSED after this many days (counted from when it was opened) is flagged overdue in the refund tracking screen and its summary.',
    nullMeaning: 'No case is flagged overdue (aging days are still shown).',
  },
  maxSubAccountsPerAccount: {
    kind: 'int',
    min: 1,
    max: 100_000,
    nullable: false,
    // C4 (client D4): each account (root or sub-account) may own up to 100 sub-accounts. Lowering it binds NEW creations only.
    default: 100,
    description: 'C4: maximum live sub-accounts one account may own directly (default 100, counted per account, nested accounts have their own 100).',
  },
  maxSubAccountDepth: {
    kind: 'int',
    min: 1,
    max: 100,
    nullable: false,
    // D-C4-5: matches MLM_NETWORK_MAX_DEPTH (20), the depth the tree views and the commission walks are tuned for.
    default: 20,
    description: 'C4: how deep sub-accounts may be nested (a sub-account of a sub-account is depth 2). Default 20.',
  },
  subAccountCreationsPerHour: {
    kind: 'int',
    min: 1,
    max: 10_000,
    nullable: false,
    default: 30,
    description:
      'C4: how many sub-account creations (owner or admin path, failed attempts included) one ACTOR may start per clock hour. Counted per actor in Redis, on top of the per-IP rate limit. It does not cap the size of a tree (100 per account is the business rule).',
  },
  taxEnabled: {
    kind: 'bool',
    nullable: false,
    default: false,
    description:
      'C1-8 (client Q7): when on, the dividend sales base excludes tax, assuming order prices are tax-INCLUSIVE: base = floor(base_before_tax x 10000 / (10000 + rate bps)) per order. Off = unchanged (prices include tax, nothing is removed). Only the dividend report uses it; commission formulas are not affected.',
  },
  dividendAutoCreditEnabled: {
    kind: 'bool',
    nullable: false,
    default: false,
    description:
      'C5: when on, a locked dividend quarter is settled automatically (hourly job, or the run route): the pool is frozen once into dividend_settlements / items and each account is credited to its wallet in its own transaction. Off (default) = nothing is written and nothing is credited. WARNING: turn on only after the client has decided the first quarter (set dividendAutoCreditFromQuarter first); turning it on settles every locked quarter that has slots and is not settled yet.',
  },
  dividendAutoCreditFromQuarter: {
    kind: 'int',
    min: 20001,
    max: 21004,
    nullable: true,
    default: null,
    description:
      'C5 guard: the FIRST dividend quarter the automatic credit may settle, encoded YYYYQ (20264 = 2026 Q4; year 2000..2100, last digit 1..4). While it is empty NOTHING is settled even if dividendAutoCreditEnabled is on; quarters before it are never settled (the client may already have paid them by hand). Set it BEFORE turning the switch on. A COMPLETED or FAILED settlement is never touched by a later change.',
    nullMeaning: 'Not set: the automatic credit settles nothing (the run route answers 409 DIVIDEND_AUTO_CREDIT_FROM_REQUIRED).',
  },
  shippingFeeTwd: {
    kind: 'int',
    min: 0,
    max: 1_000_000,
    nullable: false,
    // Spec 11/11 s2.2: the shipping fee comes from the fee set-up. Default 5.00 = the former flat stub, so nothing changes until edited.
    default: 5,
    description:
      'Shipping fee in whole TWD (0..1,000,000) charged on every checkout and recorded on the order (spec 11/11: "Set up các loại phí"). Orders already placed keep the fee they were created with. Default 5.',
  },
  withdrawMinPoints: {
    kind: 'int',
    min: 1000,
    max: 1_000_000_000,
    nullable: false,
    default: 1000,
    description:
      'MQ-05: the smallest withdrawal request, in points (1 point = 1 TWD; a multiple of 1000). Default 1000. Requests already made are not affected.',
  },
  withdrawMaxPerMonth: {
    kind: 'int',
    min: 1,
    max: 31,
    nullable: false,
    default: 2,
    description:
      'MQ-05: how many withdrawal requests one account may make per calendar month of its region. Rejected requests count; failed bank transfers do not. Default 2.',
  },
  withdrawMinGapDays: {
    kind: 'int',
    min: 0,
    max: 365,
    nullable: false,
    default: 14,
    description:
      'MQ-05: days that must pass between two withdrawal requests of one account, counted on the calendar of its region (0 = no gap). Default 14.',
  },
  loyaltyBonusEnabled: {
    kind: 'bool',
    nullable: false,
    default: false,
    description:
      'MQ-08: the 12-month bonus (全勤獎). When on, a member with at least one single order of 2,000 TWD or more in each of 12 consecutive months earns 28,000 TWD, again after every 12 months. Counting starts at the month the switch was turned on (earlier orders never count). Off (default) = nothing is calculated; bonuses already paid stay and are still clawed back on a refund.',
  },
  taxRatePercent: {
    kind: 'decimal',
    min: 0,
    max: 100,
    decimals: 2,
    nullable: false,
    default: 0,
    description:
      'C1-8: tax rate in percent (0..100, 2 decimals) used when taxEnabled is on, e.g. 5 or 5.25.',
  },
} as const satisfies Record<string, SettingDef>;

export type SettingKey = keyof typeof SETTING_DEFS;

export const SETTING_KEYS = Object.keys(SETTING_DEFS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFS, key);
}

/** Returns an error message, or null when `value` satisfies the schema of `key`. */
export function validateSettingValue(key: SettingKey, value: unknown): string | null {
  const def: SettingDef = SETTING_DEFS[key];
  if (value === null) {
    return def.nullable ? null : `${key} cannot be null`;
  }
  if (def.kind === 'bool') {
    return typeof value === 'boolean' ? null : `${key} must be true or false`;
  }
  if (def.kind === 'decimal') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return `${key} must be a number with at most ${def.decimals} decimals`;
    }
    // the shortest decimal text of the number must have <= `decimals` decimals (rejects 1e-7, 5.255)
    if (!new RegExp(`^\\d+(\\.\\d{1,${def.decimals}})?$`).test(String(value))) {
      return `${key} must be a number with at most ${def.decimals} decimals`;
    }
    if (value < def.min || value > def.max) {
      return `${key} must be between ${def.min} and ${def.max}`;
    }
    return null;
  }
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return `${key} must be an integer${def.nullable ? ' or null' : ''}`;
  }
  if (value < def.min || value > def.max) {
    return `${key} must be between ${def.min} and ${def.max}`;
  }
  if (key === 'withdrawMinPoints' && value % 1000 !== 0) {
    return `${key} must be a multiple of 1000`;
  }
  // C5: YYYYQ encoding, the last digit is the quarter
  if (key === 'dividendAutoCreditFromQuarter' && (value % 10 < 1 || value % 10 > 4)) {
    return `${key} must end in a quarter digit 1..4 (e.g. 20264 = 2026 Q4)`;
  }
  return null;
}

/** Tax rate in basis points (1% = 100) from the stored percent; 0 while tax is off. */
export function taxRateBps(enabled: boolean, ratePercent: number): number {
  return enabled ? Math.round(ratePercent * 100) : 0;
}
