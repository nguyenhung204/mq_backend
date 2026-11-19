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

export type SettingDef = IntSettingDef;
export type SettingValue = number | null;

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
    description: 'Maximum dividend slots one root account may hold (default 100).',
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
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return `${key} must be an integer${def.nullable ? ' or null' : ''}`;
  }
  if (value < def.min || value > def.max) {
    return `${key} must be between ${def.min} and ${def.max}`;
  }
  return null;
}
