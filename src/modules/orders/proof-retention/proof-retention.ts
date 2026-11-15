import {
  PAYMENT_PROOF_NOTICE_DAYS_BEFORE,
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

// ── R7: payment proofs, 1 year from order completion ─────────────────────────

/**
 * Midnight Asia/Taipei (as an instant) of the first day a payment proof may be
 * deleted: completion date + 1 year + 1 day, all on the Taipei calendar.
 * Completed 2026-11-15 -> deletable from 2027-11-16 00:00 Taipei.
 * A 29 February completion has its anniversary on 1 March of a common year
 * (the later reading, so a proof is never kept shorter than a year), hence
 * deletable from 2 March.
 */
export function proofDeletableFrom(completedAt: Date): Date {
  const local = new Date(completedAt.getTime() + TAIPEI_OFFSET_MS);
  // Date.UTC rolls 29 Feb of a common year over to 1 March, which is the rule above.
  const anniversary = Date.UTC(
    local.getUTCFullYear() + 1,
    local.getUTCMonth(),
    local.getUTCDate(),
  );
  return new Date(anniversary + MS_DAY - TAIPEI_OFFSET_MS);
}

/** Instant (midnight Taipei) from which the notice `daysBefore` the deletion day is due. */
export function proofNoticeDueFrom(
  completedAt: Date,
  daysBefore: (typeof PAYMENT_PROOF_NOTICE_DAYS_BEFORE)[number],
): Date {
  return new Date(proofDeletableFrom(completedAt).getTime() - daysBefore * MS_DAY);
}

/** True when the order counts as completed for retention purposes. */
export function paymentProofCompletedAt(order: {
  status: string;
  deliveredAt?: Date | string | null;
}): Date | null {
  if (order.status !== 'DELIVERED' || !order.deliveredAt) return null;
  const d = new Date(order.deliveredAt);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Purge guard used by the job: only completed orders, only from the deletion day on. */
export function isPaymentProofPurgeable(
  order: { status: string; deliveredAt?: Date | string | null },
  now: Date,
): boolean {
  const completedAt = paymentProofCompletedAt(order);
  if (!completedAt) return false;
  return now.getTime() >= proofDeletableFrom(completedAt).getTime();
}

export function toPaymentProofRetentionView(input: {
  url?: string | null;
  uploadedAt?: Date | string | null;
  purgedAt?: Date | string | null;
  order: { status: string; deliveredAt?: Date | string | null };
  now?: Date;
}): ProofRetentionView {
  const now = input.now ?? new Date();
  if (input.purgedAt) {
    return { status: 'purged', deleteAt: null, daysUntilDelete: null };
  }
  if (!input.url || !input.uploadedAt) {
    return { status: 'none', deleteAt: null, daysUntilDelete: null };
  }
  const completedAt = paymentProofCompletedAt(input.order);
  // Not completed: kept until it is; there is no deletion date yet.
  if (!completedAt) {
    return { status: 'live', deleteAt: null, daysUntilDelete: null };
  }
  const deleteAt = proofDeletableFrom(completedAt);
  const leftMs = deleteAt.getTime() - now.getTime();
  const daysUntilDelete = leftMs <= 0 ? 0 : Math.max(1, Math.ceil(leftMs / MS_DAY));
  const firstNotice = Math.max(...PAYMENT_PROOF_NOTICE_DAYS_BEFORE);
  return {
    status: daysUntilDelete <= firstNotice ? 'notice' : 'live',
    deleteAt: deleteAt.toISOString(),
    daysUntilDelete,
  };
}

/**
 * Payment proof of a CANCELLED / REFUNDED / REFUND_APPROVED order (including a DELIVERED
 * order that was refunded later): kept for the upload-based period only (same cutoff as the
 * RMA files), not for a year. In-flight and DELIVERED orders never match here.
 */
export function isClosedOrderPaymentProofPurgeable(
  order: { status: string },
  file: { uploadedAt: Date },
  now: Date,
): boolean {
  return (
    (CLOSED_STATUS_VALUES as readonly string[]).includes(order.status) &&
    file.uploadedAt.getTime() <= proofPurgeCutoffAt(now).getTime()
  );
}

const CLOSED_STATUS_VALUES = ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED'] as const;
