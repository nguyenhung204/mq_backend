import {
  PROOF_NOTICE_DAY,
  PROOF_REMIND_DAY,
  PROOF_RETENTION_DAYS,
} from '../../../common/constants/order.constants';
import {
  proofNoticeCutoffAt,
  proofPurgeCutoffAt,
  proofRemindCutoffAt,
  toProofRetentionView,
} from './proof-retention';

describe('proof-retention cutoffs', () => {
  const now = new Date('2026-08-24T10:00:00.000Z');

  it('uses elapsed days independent of machine TZ', () => {
    expect(PROOF_NOTICE_DAY).toBe(30);
    expect(PROOF_REMIND_DAY).toBe(45);
    expect(PROOF_RETENTION_DAYS).toBe(60);
    expect(proofNoticeCutoffAt(now).toISOString()).toBe(
      '2026-07-25T10:00:00.000Z',
    );
    expect(proofRemindCutoffAt(now).toISOString()).toBe(
      '2026-07-10T10:00:00.000Z',
    );
    expect(proofPurgeCutoffAt(now).toISOString()).toBe(
      '2026-06-25T10:00:00.000Z',
    );
  });

  it('marks live vs notice vs purged from upload/purge stamps', () => {
    const uploadedAt = new Date('2026-07-25T10:00:00.000Z'); // exactly 30d
    expect(
      toProofRetentionView({
        url: 'https://cdn.example/p.webp',
        uploadedAt,
        now,
      }).status,
    ).toBe('notice');
    expect(
      toProofRetentionView({
        url: 'https://cdn.example/p.webp',
        uploadedAt: new Date('2026-08-20T10:00:00.000Z'),
        now,
      }).status,
    ).toBe('live');
    expect(
      toProofRetentionView({
        url: null,
        uploadedAt,
        purgedAt: now,
        now,
      }).status,
    ).toBe('purged');
    expect(
      toProofRetentionView({
        url: null,
        uploadedAt: null,
        purgedAt: null,
        now,
      }).status,
    ).toBe('none');
  });
});
