import { staleBillSince } from './stale-bill-clock';

describe('staleBillSince', () => {
  const a = new Date('2026-11-01T00:00:00Z');
  const b = new Date('2026-11-09T00:00:00Z');
  it('first proof without a rejection; latest upload after one; falls back when the upload stamp is missing', () => {
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: b, paymentRejectCount: 0 })).toBe(a);
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: b })).toBe(a);
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: b, paymentRejectCount: 2 })).toBe(b);
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: null, paymentRejectCount: 1 })).toBe(a);
    expect(staleBillSince({})).toBeNull();
  });

  it('a re-upload after ANY rejection (staff reject leaves the count at 0) is the clock; it wins over the legacy rule', () => {
    const r = new Date('2026-11-12T00:00:00Z');
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: b, paymentRejectCount: 0, paymentReuploadedAt: r })).toBe(r);
    expect(staleBillSince({ paymentFirstProofAt: a, paymentProofUploadedAt: b, paymentRejectCount: 2, paymentReuploadedAt: r })).toBe(r);
    expect(staleBillSince({ paymentFirstProofAt: a, paymentReuploadedAt: null })).toBe(a);
  });
});

