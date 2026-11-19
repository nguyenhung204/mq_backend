import {
  PAYMENT_PROOF_NOTICE_DAYS_BEFORE,
  PAYMENT_PROOF_RETENTION_YEARS,
  PROOF_NOTICE_DAY,
  PROOF_REMIND_DAY,
  PROOF_RETENTION_DAYS,
} from '../../../common/constants/order.constants';

const MS_DAY = 24 * 3600_000;
/** Asia/Taipei is UTC+8 all year (no DST), so a fixed offset is exact. */
const TAIPEI_OFFSET_MS = 8 * 3600_000;

export type ProofRetentionStatus = 'none' | 'live' | 'notice' | 'purged';

export type ProofRetentionView = {
  status: ProofRetentionStatus;
  deleteAt: string | null;
  daysUntilDelete: number | null;
};

export function proofDeleteAt(uploadedAt: Date): Date {
  return new Date(uploadedAt.getTime() + PROOF_RETENTION_DAYS * MS_DAY);
}

export function proofNoticeCutoffAt(now = new Date()): Date {
  return new Date(now.getTime() - PROOF_NOTICE_DAY * MS_DAY);
}

export function proofRemindCutoffAt(now = new Date()): Date {
  return new Date(now.getTime() - PROOF_REMIND_DAY * MS_DAY);
}

export function proofPurgeCutoffAt(now = new Date()): Date {
  return new Date(now.getTime() - PROOF_RETENTION_DAYS * MS_DAY);
}

export function toProofRetentionView(input: {
  url?: string | null;
  uploadedAt?: Date | string | null;
  purgedAt?: Date | string | null;
  now?: Date;
}): ProofRetentionView {
  const now = input.now ?? new Date();
  if (input.purgedAt) {
    return { status: 'purged', deleteAt: null, daysUntilDelete: null };
  }
  if (!input.url || !input.uploadedAt) {
    return { status: 'none', deleteAt: null, daysUntilDelete: null };
  }
  const uploadedAt = new Date(input.uploadedAt);
  if (Number.isNaN(uploadedAt.getTime())) {
    return { status: 'none', deleteAt: null, daysUntilDelete: null };
  }
  const deleteAt = proofDeleteAt(uploadedAt);
  const leftMs = deleteAt.getTime() - now.getTime();
  const daysUntilDelete =
    leftMs <= 0 ? 0 : Math.max(1, Math.ceil(leftMs / MS_DAY));
  const remainingCap = PROOF_RETENTION_DAYS - PROOF_NOTICE_DAY;
  const status: ProofRetentionStatus =
    daysUntilDelete <= remainingCap ? 'notice' : 'live';
  return {
    status,
    deleteAt: deleteAt.toISOString(),
    daysUntilDelete,
  };
}

// ── R7 + C1-5: payment proofs, 2 years from completion / cancel / refund ─────

/** Statuses whose bills are kept 2 years from the cancel / refund date instead of the delivery date. */
export const CLOSED_PROOF_STATUSES = ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED'] as const;

/**
 * Midnight Asia/Taipei (as an instant) of the first day a payment proof may be
 * deleted: start date + 2 years + 1 day, all on the Taipei calendar.
 * Completed 2026-11-15 -> deletable from 2028-11-16 00:00 Taipei.
 * A 29 February start has its anniversary on 1 March of a common year
 * (the later reading, so a proof is never kept shorter than the period), hence
 * deletable from 2 March (two years after a leap day is never a leap year).
 */
export function proofDeletableFrom(startAt: Date): Date {
  const local = new Date(startAt.getTime() + TAIPEI_OFFSET_MS);
  // Date.UTC rolls 29 Feb of a common year over to 1 March, which is the rule above.
  const anniversary = Date.UTC(
    local.getUTCFullYear() + PAYMENT_PROOF_RETENTION_YEARS,
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  return new Date(anniversary + MS_DAY - TAIPEI_OFFSET_MS);
}

/** Instant (midnight Taipei) from which the (single) notice `daysBefore` the deletion day is due. */
export function proofNoticeDueFrom(
  startAt: Date,
  daysBefore: (typeof PAYMENT_PROOF_NOTICE_DAYS_BEFORE)[number],
): Date {
  return new Date(proofDeletableFrom(startAt).getTime() - daysBefore * MS_DAY);
}

type ProofOrder = {
  status: string;
  deliveredAt?: Date | string | null;
  /** Latest cancel / refund moment (status history), for a closed order. */
  closedAt?: Date | string | null;
};

/**
 * The date the retention period starts from: delivery for a completed order,
 * cancel/refund date for a closed one, null while the order is in flight (kept).
 */
export function paymentProofRetentionStart(order: ProofOrder): Date | null {
  let raw: Date | string | null | undefined = null;
  if (order.status === 'DELIVERED') raw = order.deliveredAt;
  else if ((CLOSED_PROOF_STATUSES as readonly string[]).includes(order.status)) raw = order.closedAt;
  if (!raw) return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Purge guard used by the job: only orders with a retention start, only from the deletion day on. */
export function isPaymentProofPurgeable(order: ProofOrder, now: Date): boolean {
  const start = paymentProofRetentionStart(order);
  if (!start) return false;
  return now.getTime() >= proofDeletableFrom(start).getTime();
}

export function toPaymentProofRetentionView(input: {
  url?: string | null;
  uploadedAt?: Date | string | null;
  purgedAt?: Date | string | null;
  order: ProofOrder;
  now?: Date;
}): ProofRetentionView {
  const now = input.now ?? new Date();
  if (input.purgedAt) {
    return { status: 'purged', deleteAt: null, daysUntilDelete: null };
  }
  if (!input.url || !input.uploadedAt) {
    return { status: 'none', deleteAt: null, daysUntilDelete: null };
  }
  const start = paymentProofRetentionStart(input.order);
  // No start date known (in flight, or a closed order whose date the caller did not load):
  // kept, and no deletion date is shown.
  if (!start) {
    return { status: 'live', deleteAt: null, daysUntilDelete: null };
  }
  const deleteAt = proofDeletableFrom(start);
  const leftMs = deleteAt.getTime() - now.getTime();
  const daysUntilDelete = leftMs <= 0 ? 0 : Math.max(1, Math.ceil(leftMs / MS_DAY));
  const firstNotice = Math.max(...PAYMENT_PROOF_NOTICE_DAYS_BEFORE);
  return {
    status: daysUntilDelete <= firstNotice ? 'notice' : 'live',
    deleteAt: deleteAt.toISOString(),
    daysUntilDelete,
  };
}
