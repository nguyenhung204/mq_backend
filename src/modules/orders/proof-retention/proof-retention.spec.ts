import {
  PROOF_NOTICE_DAY,
  PROOF_REMIND_DAY,
  PROOF_RETENTION_DAYS,
} from '../../../common/constants/order.constants';
import {
  isClosedOrderPaymentProofPurgeable,
  proofNoticeCutoffAt,
  proofPurgeCutoffAt,
  isPaymentProofPurgeable,
  proofDeletableFrom,
  proofNoticeDueFrom,
  proofRemindCutoffAt,
  toPaymentProofRetentionView,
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

describe('R7 payment proof retention: 1 year from completion (Asia/Taipei dates)', () => {
  const iso = (d: Date) => d.toISOString();

  it('completed 2026-11-15 -> deletable from 2027-11-16 (Taipei midnight)', () => {
    expect(iso(proofDeletableFrom(new Date('2026-11-15T04:00:00Z')))).toBe('2027-11-15T16:00:00.000Z');
  });

  it('uses the Taipei calendar date: 2026-11-14T16:00Z is already 2026-11-15 in Taipei', () => {
    // 15 Nov 00:00 Taipei and 15 Nov 23:59 Taipei give the same deletion day
    expect(iso(proofDeletableFrom(new Date('2026-11-14T16:00:00Z')))).toBe('2027-11-15T16:00:00.000Z');
    expect(iso(proofDeletableFrom(new Date('2026-11-15T15:59:59Z')))).toBe('2027-11-15T16:00:00.000Z');
    // one second later it is 16 Nov in Taipei: a day later
    expect(iso(proofDeletableFrom(new Date('2026-11-15T16:00:00Z')))).toBe('2027-11-16T16:00:00.000Z');
    // 13:59Z the day before is still 14 Nov (UTC 15 Nov would be wrong the other way round)
    expect(iso(proofDeletableFrom(new Date('2026-11-14T15:59:59Z')))).toBe('2027-11-14T16:00:00.000Z');
  });

  it('leap day: completed 2024-02-29 -> anniversary 2025-03-01, deletable from 2025-03-02', () => {
    expect(iso(proofDeletableFrom(new Date('2024-02-29T04:00:00Z')))).toBe('2025-03-01T16:00:00.000Z');
  });

  it('completed 2023-02-28 -> anniversary 2024-02-28 (a leap-year Feb 29 is not skipped), deletable from 2024-02-29', () => {
    expect(iso(proofDeletableFrom(new Date('2023-02-28T04:00:00Z')))).toBe('2024-02-28T16:00:00.000Z');
  });

  it('completed 2023-03-01 -> deletable from 2024-03-02', () => {
    expect(iso(proofDeletableFrom(new Date('2023-03-01T04:00:00Z')))).toBe('2024-03-01T16:00:00.000Z');
  });

  it('year end: completed 2025-12-31 -> deletable from 2027-01-01', () => {
    expect(iso(proofDeletableFrom(new Date('2025-12-31T04:00:00Z')))).toBe('2026-12-31T16:00:00.000Z');
  });

  it('notices are due 30 and 15 days before the deletion day', () => {
    const c = new Date('2026-11-15T04:00:00Z'); // deletion day 2027-11-16
    expect(iso(proofNoticeDueFrom(c, 30))).toBe('2027-10-16T16:00:00.000Z'); // 2027-10-17 Taipei
    expect(iso(proofNoticeDueFrom(c, 15))).toBe('2027-10-31T16:00:00.000Z'); // 2027-11-01 Taipei
  });

  describe('purge guard', () => {
    const delivered = { status: 'DELIVERED', deliveredAt: new Date('2026-11-15T04:00:00Z') };
    const from = new Date('2027-11-15T16:00:00Z');

    it('purgeable exactly at the start of the deletion day, not one ms earlier', () => {
      expect(isPaymentProofPurgeable(delivered, from)).toBe(true);
      expect(isPaymentProofPurgeable(delivered, new Date(from.getTime() - 1))).toBe(false);
    });

    it('the anniversary day itself (2027-11-15 Taipei, 23:59) is still protected', () => {
      expect(isPaymentProofPurgeable(delivered, new Date('2027-11-15T15:59:59Z'))).toBe(false);
    });

    it.each(['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED', 'CANCELLED', 'REFUND_APPROVED', 'REFUNDED'])(
      '%s is never purgeable, however old',
      (status) => {
        expect(isPaymentProofPurgeable({ ...delivered, status }, new Date('2099-01-01T00:00:00Z'))).toBe(false);
      },
    );

    it('DELIVERED without delivered_at (or with garbage) is never purgeable', () => {
      expect(isPaymentProofPurgeable({ status: 'DELIVERED', deliveredAt: null }, new Date('2099-01-01'))).toBe(false);
      expect(isPaymentProofPurgeable({ status: 'DELIVERED', deliveredAt: 'nope' }, new Date('2099-01-01'))).toBe(false);
    });
  });

  describe('view', () => {
    const url = 'https://cdn.example/p.webp';
    const uploadedAt = new Date('2026-11-15T03:00:00Z');
    const delivered = { status: 'DELIVERED', deliveredAt: new Date('2026-11-15T04:00:00Z') };

    it('not completed: live, no deletion date', () => {
      expect(
        toPaymentProofRetentionView({ url, uploadedAt, order: { status: 'PENDING', deliveredAt: null }, now: new Date('2030-01-01') }),
      ).toEqual({ status: 'live', deleteAt: null, daysUntilDelete: null });
    });

    it('completed: live until 30 days before, then notice; deleteAt is the deletion day', () => {
      const live = toPaymentProofRetentionView({ url, uploadedAt, order: delivered, now: new Date('2027-10-16T15:59:59Z') });
      expect(live.status).toBe('live');
      expect(live.deleteAt).toBe('2027-11-15T16:00:00.000Z');
      const notice = toPaymentProofRetentionView({ url, uploadedAt, order: delivered, now: new Date('2027-10-16T16:00:00Z') });
      expect(notice).toMatchObject({ status: 'notice', daysUntilDelete: 30 });
    });

    it('purged and none keep their meaning', () => {
      expect(toPaymentProofRetentionView({ url: null, uploadedAt, purgedAt: new Date(), order: delivered }).status).toBe('purged');
      expect(toPaymentProofRetentionView({ url: null, uploadedAt: null, order: delivered }).status).toBe('none');
    });
  });
});

describe('isClosedOrderPaymentProofPurgeable (JS guard of the upload-based rule)', () => {
  const now = new Date('2026-11-15T00:00:00Z');
  const cutoff = proofPurgeCutoffAt(now);
  it('purgeable exactly at the 60-day cutoff, kept 1 ms younger; only for closed statuses', () => {
    for (const status of ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED']) {
      expect(isClosedOrderPaymentProofPurgeable({ status }, { uploadedAt: cutoff }, now)).toBe(true);
      expect(isClosedOrderPaymentProofPurgeable({ status }, { uploadedAt: new Date(cutoff.getTime() + 1) }, now)).toBe(false);
      expect(isClosedOrderPaymentProofPurgeable({ status }, { uploadedAt: new Date(cutoff.getTime() - 1) }, now)).toBe(true);
    }
    for (const status of ['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED', 'DELIVERED']) {
      expect(isClosedOrderPaymentProofPurgeable({ status }, { uploadedAt: new Date(0) }, now)).toBe(false);
    }
  });
});

