import {
  PROOF_NOTICE_DAY,
  PROOF_REMIND_DAY,
  PROOF_RETENTION_DAYS,
} from '../../../common/constants/order.constants';
import {
  proofNoticeCutoffAt,
  proofPurgeCutoffAt,
  isPaymentProofPurgeable,
  paymentProofRetentionStart,
  proofDeletableFrom,
  proofNoticeDueFrom,
  proofRemindCutoffAt,
  toPaymentProofRetentionView,
  toProofRetentionView,
} from './proof-retention';

describe('proof-retention cutoffs', () => {
  const now = new Date('2026-08-24T10:00:00.000Z');

  it('uses elapsed days independent of machine TZ', () => {
    expect(PROOF_NOTICE_DAY).toBe(701);
    expect(PROOF_REMIND_DAY).toBe(716);
    expect(PROOF_RETENTION_DAYS).toBe(731);
    expect(proofNoticeCutoffAt(now).toISOString()).toBe(
      '2024-09-22T10:00:00.000Z',
    );
    expect(proofRemindCutoffAt(now).toISOString()).toBe(
      '2024-09-07T10:00:00.000Z',
    );
    expect(proofPurgeCutoffAt(now).toISOString()).toBe(
      '2024-08-23T10:00:00.000Z',
    );
  });

  it('marks live vs notice vs purged from upload/purge stamps', () => {
    const uploadedAt = new Date('2024-09-22T10:00:00.000Z'); // exactly 701 days: 30 before deletion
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

describe('R7 + C1-5 payment proof retention: 2 years from completion / cancel / refund (Asia/Taipei dates)', () => {
  const iso = (d: Date) => d.toISOString();

  it('completed 2026-11-15 -> deletable from 2028-11-16 (Taipei midnight)', () => {
    expect(iso(proofDeletableFrom(new Date('2026-11-15T04:00:00Z')))).toBe('2028-11-15T16:00:00.000Z');
  });

  it('uses the Taipei calendar date: 2026-11-14T16:00Z is already 2026-11-15 in Taipei', () => {
    expect(iso(proofDeletableFrom(new Date('2026-11-14T16:00:00Z')))).toBe('2028-11-15T16:00:00.000Z');
    expect(iso(proofDeletableFrom(new Date('2026-11-15T15:59:59Z')))).toBe('2028-11-15T16:00:00.000Z');
    expect(iso(proofDeletableFrom(new Date('2026-11-15T16:00:00Z')))).toBe('2028-11-16T16:00:00.000Z');
    expect(iso(proofDeletableFrom(new Date('2026-11-14T15:59:59Z')))).toBe('2028-11-14T16:00:00.000Z');
  });

  it('leap day: started 2024-02-29 -> anniversary 2026-03-01, deletable from 2026-03-02 (Taipei)', () => {
    expect(iso(proofDeletableFrom(new Date('2024-02-29T04:00:00Z')))).toBe('2026-03-01T16:00:00.000Z');
  });

  it('started 2022-02-28 -> anniversary 2024-02-28 (a leap-year Feb 29 is not skipped), deletable from 2024-02-29', () => {
    expect(iso(proofDeletableFrom(new Date('2022-02-28T04:00:00Z')))).toBe('2024-02-28T16:00:00.000Z');
  });

  it('year end: started 2025-12-31 -> deletable from 2028-01-01 (Taipei)', () => {
    expect(iso(proofDeletableFrom(new Date('2025-12-31T04:00:00Z')))).toBe('2027-12-31T16:00:00.000Z');
  });

  it('the one notice is due 30 days before the deletion day', () => {
    const c = new Date('2026-11-15T04:00:00Z'); // deletion day 2028-11-16
    expect(iso(proofNoticeDueFrom(c, 30))).toBe('2028-10-16T16:00:00.000Z'); // 2028-10-17 Taipei
  });

  describe('retention start', () => {
    const d = new Date('2026-11-15T04:00:00Z');
    const c = new Date('2026-03-01T04:00:00Z');
    it('DELIVERED starts at delivered_at; CANCELLED / REFUNDED / REFUND_APPROVED at the cancel/refund moment; in flight never', () => {
      expect(paymentProofRetentionStart({ status: 'DELIVERED', deliveredAt: d, closedAt: c })).toEqual(d);
      for (const status of ['CANCELLED', 'REFUNDED', 'REFUND_APPROVED']) {
        expect(paymentProofRetentionStart({ status, deliveredAt: d, closedAt: c })).toEqual(c);
        expect(paymentProofRetentionStart({ status, deliveredAt: d, closedAt: null })).toBeNull();
      }
      for (const status of ['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED']) {
        expect(paymentProofRetentionStart({ status, deliveredAt: d, closedAt: c })).toBeNull();
      }
    });
  });

  describe('purge guard', () => {
    const delivered = { status: 'DELIVERED', deliveredAt: new Date('2026-11-15T04:00:00Z') };
    const from = new Date('2028-11-15T16:00:00Z');

    it('purgeable exactly at the start of the deletion day, not one ms earlier', () => {
      expect(isPaymentProofPurgeable(delivered, from)).toBe(true);
      expect(isPaymentProofPurgeable(delivered, new Date(from.getTime() - 1))).toBe(false);
    });

    it('one year after completion (the old rule) is protected now', () => {
      expect(isPaymentProofPurgeable(delivered, new Date('2027-11-16T00:00:00Z'))).toBe(false);
    });

    it('the anniversary day itself (2028-11-15 Taipei, 23:59) is still protected', () => {
      expect(isPaymentProofPurgeable(delivered, new Date('2028-11-15T15:59:59Z'))).toBe(false);
    });

    it.each(['CANCELLED', 'REFUND_APPROVED', 'REFUNDED'])(
      '%s: 2 years from the cancel/refund date, not from delivery or upload',
      (status) => {
        const o = { status, deliveredAt: delivered.deliveredAt, closedAt: new Date('2026-12-01T04:00:00Z') };
        expect(isPaymentProofPurgeable(o, new Date('2028-12-01T15:59:59Z'))).toBe(false);
        expect(isPaymentProofPurgeable(o, new Date('2028-12-01T16:00:00Z'))).toBe(true);
        expect(isPaymentProofPurgeable({ ...o, closedAt: null }, new Date('2099-01-01T00:00:00Z'))).toBe(false);
      },
    );

    it.each(['PENDING', 'PAID', 'CONFIRMED', 'PACKED', 'SHIPPED'])('%s is never purgeable, however old', (status) => {
      expect(isPaymentProofPurgeable({ ...delivered, status }, new Date('2099-01-01T00:00:00Z'))).toBe(false);
    });

    it('DELIVERED without delivered_at (or with garbage) is never purgeable', () => {
      expect(isPaymentProofPurgeable({ status: 'DELIVERED', deliveredAt: null }, new Date('2099-01-01'))).toBe(false);
      expect(isPaymentProofPurgeable({ status: 'DELIVERED', deliveredAt: 'nope' }, new Date('2099-01-01'))).toBe(false);
    });
  });

  describe('view', () => {
    const url = 'https://cdn.example/p.webp';
    const uploadedAt = new Date('2026-11-15T03:00:00Z');
    const delivered = { status: 'DELIVERED', deliveredAt: new Date('2026-11-15T04:00:00Z') };

    it('in flight: live, no deletion date', () => {
      expect(
        toPaymentProofRetentionView({ url, uploadedAt, order: { status: 'PENDING', deliveredAt: null }, now: new Date('2030-01-01') }),
      ).toEqual({ status: 'live', deleteAt: null, daysUntilDelete: null });
    });

    it('completed: live until 30 days before, then notice; deleteAt is the deletion day', () => {
      const live = toPaymentProofRetentionView({ url, uploadedAt, order: delivered, now: new Date('2028-10-16T15:59:59Z') });
      expect(live.status).toBe('live');
      expect(live.deleteAt).toBe('2028-11-15T16:00:00.000Z');
      const notice = toPaymentProofRetentionView({ url, uploadedAt, order: delivered, now: new Date('2028-10-16T16:00:00Z') });
      expect(notice).toMatchObject({ status: 'notice', daysUntilDelete: 30 });
    });

    it('closed order with a known cancel date gets a deletion date; without one it shows live', () => {
      const closed = { status: 'CANCELLED', deliveredAt: null, closedAt: new Date('2026-12-01T04:00:00Z') };
      expect(toPaymentProofRetentionView({ url, uploadedAt, order: closed, now: new Date('2027-01-01') }).deleteAt).toBe(
        '2028-12-01T16:00:00.000Z',
      );
      expect(toPaymentProofRetentionView({ url, uploadedAt, order: { status: 'CANCELLED' }, now: new Date('2027-01-01') })).toEqual({
        status: 'live',
        deleteAt: null,
        daysUntilDelete: null,
      });
    });

    it('purged and none keep their meaning', () => {
      expect(toPaymentProofRetentionView({ url: null, uploadedAt, purgedAt: new Date(), order: delivered }).status).toBe('purged');
      expect(toPaymentProofRetentionView({ url: null, uploadedAt: null, order: delivered }).status).toBe('none');
    });
  });
});
