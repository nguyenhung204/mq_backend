export enum WalletTxDirection {
  IN = 'IN',
  OUT = 'OUT',
}

export enum WalletTxReason {
  P2P = 'P2P',
  WITHDRAW_FREEZE = 'WITHDRAW_FREEZE',
  WITHDRAW_RELEASE = 'WITHDRAW_RELEASE',
  WITHDRAW_COMPLETE = 'WITHDRAW_COMPLETE',
  REFERRAL = 'REFERRAL',
  TEAM = 'TEAM',
  GLOBAL = 'GLOBAL',
  /** @deprecated 全勤獎 removed (R1); kept so historical wallet rows stay readable. */
  LOYALTY = 'LOYALTY',
  ADJUST = 'ADJUST',
  SELLER_PAYOUT = 'SELLER_PAYOUT',
  /** C5: automatic dividend (quarterly profit share of the franchise owners) credited when a locked quarter is settled. */
  DIVIDEND = 'DIVIDEND',
}

export enum PayoutRequestStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
  PAY_FAILED = 'PAY_FAILED',
  /** Claimed by process(); gateway call in flight or outcome unknown. Frozen funds stay frozen. */
  PROCESSING = 'PROCESSING',
  /** Gateway reported success but the wallet settlement failed; needs manual reconcile (gatewayRef kept). */
  PAID_UNRECONCILED = 'PAID_UNRECONCILED',
}

/** @deprecated Prefer WALLET_CURRENCY_PTS — wallet holds points, not fiat TWD. */
export const WALLET_CURRENCY_TWD = 'TWD';
/** Wallet ledger unit after off-platform points model. */
export const WALLET_CURRENCY_PTS = 'PTS';

/** MQ-05 / MQ-06: members send and withdraw points in steps of this size. */
export const WALLET_STEP_POINTS = 1000;
/** Default USD value of 1 PTS; Super Admin may override via finance config. */
export const DEFAULT_POINT_USD_VALUE = 0.99999;
export const MLM_NETWORK_MAX_DEPTH = 20;
export const MLM_NETWORK_MAX_NODES = 500;
export const REFERRAL_CODE_LENGTH = 8;
