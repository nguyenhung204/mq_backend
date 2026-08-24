import {
  PROOF_NOTICE_DAY,
  PROOF_REMIND_DAY,
  PROOF_RETENTION_DAYS,
} from '../../../common/constants/order.constants';

const MS_DAY = 24 * 3600_000;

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
