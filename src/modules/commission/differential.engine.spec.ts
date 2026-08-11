import {
  calcDifferential,
  calcTwoNodeTeamPay,
  referralPercentForRank,
  resolveReferralRate,
  teamPercentForRank,
} from './differential.engine';

describe('differential.engine', () => {
  const VOLUME = 100_000_000;

  it('team percents match rank table', () => {
    expect(teamPercentForRank(1)).toBe(0);
    expect(teamPercentForRank(3)).toBe(0.02);
    expect(teamPercentForRank(10)).toBe(0.13);
  });

  it('referral caps at 10% from rank 6+', () => {
    expect(referralPercentForRank(0)).toBe(0.05);
    expect(referralPercentForRank(1)).toBe(0.05);
    expect(referralPercentForRank(6)).toBe(0.1);
    expect(referralPercentForRank(10)).toBe(0.1);
  });

  it('resolveReferralRate ignores override and uses rank table (capped 10%)', () => {
    expect(resolveReferralRate(1, null)).toBe(0.05);
    expect(resolveReferralRate(1, 7.5)).toBe(0.05);
    expect(resolveReferralRate(1, 15)).toBe(0.05);
    expect(resolveReferralRate(6, 99)).toBe(0.1);
  });

  it('golden case 1: me=3 f1=1 → 2%', () => {
    expect(calcTwoNodeTeamPay(3, 1, VOLUME)).toBe(2_000_000);
  });

  it('golden case 13: me=3 f1=3 → 0', () => {
    expect(calcTwoNodeTeamPay(3, 3, VOLUME)).toBe(0);
  });

  it('golden case 16: me=4 f1=5 → 0 (lower than f1)', () => {
    expect(calcTwoNodeTeamPay(4, 5, VOLUME)).toBe(0);
  });

  it('calcDifferential bottom-up chain', () => {
    const r = calcDifferential([1, 3], VOLUME, { includeSelf: false });
    expect(r[0].pay).toBe(0);
    expect(r[1].pay).toBe(2_000_000);
  });

  it('CONF-25 A3: Me R7 / B R3 / C R5 → C=0, Tôi 4M not 8M', () => {
    const r = calcDifferential([5, 3, 7], VOLUME, { includeSelf: false });
    expect(r[0].pay).toBe(0);
    expect(r[1].pay).toBe(0);
    expect(r[2].pay).toBe(4_000_000);
  });
});
