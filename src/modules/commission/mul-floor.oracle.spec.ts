import { mulFloorMoney } from './money-alloc';

// independent oracle (does not import any production rounding helper): expand shortest decimal string into a BigInt with a fixed 400-digit fraction
const P = 400;
function fx(x: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(Math.abs(x)))!;
  const ds = m[1] + (m[2] ?? '');
  const e10 = Number(m[3] ?? 0) - (m[2]?.length ?? 0); // value = ds * 10^e10
  const sh = e10 + P;
  return sh >= 0 ? BigInt(ds) * 10n ** BigInt(sh) : BigInt(ds) / 10n ** BigInt(-sh);
}
function oracle(a: number, r: number, d = 0): number {
  const net = (r < 0 ? -fx(r) : fx(r)) - (d < 0 ? -fx(d) : fx(d));
  if (net <= 0n || fx(a) === 0n) return 0;
  const prod = fx(a) * net; // scale 10^80
  const unit = 10n ** BigInt(2 * P - 2);
  const cents = prod / unit; // MQ-03: truncated, never rounded up
  const out = Number(`${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`);
  return a < 0 ? -out : out;
}
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

describe('mulFloorMoney vs an independent BigInt oracle (deterministic grid and seeded pseudo-random values)', () => {
  it('grid: cents x configurable rates incl ties', () => {
    const rates = [0.1, 0.07, 0.005, 0.02, 0.025, 0.0125, 0.13, 0.11, 0.0001, 0.333333, 0.1234567, 0.5, 1, 1.5];
    let n = 0;
    const bad: string[] = [];
    for (let c = 0; c <= 400000; c += 37) {
      const a = c / 100;
      for (const r of rates) for (const d of [0, 0.02, 0.1, 0.07]) {
        const g = mulFloorMoney(a, r, d), e = oracle(a, r, d);
        if (g !== e && bad.length < 10) bad.push(`${a} ${r} ${d} got ${g} exp ${e}`);
        n++;
      }
    }
    expect(n).toBeGreaterThan(600000);
    expect(bad).toEqual([]);
  });
  it('random odd numbers: long decimals, exponents, tiny, huge, leading zeros, negative, 0.005 edge', () => {
    const bad: string[] = [];
    const vals = [0.005, 0.015, 1e-7, 1.5e-7, 123456789012345.67, 9007199254740991, 1e15, 1e20, 1e21, 1e300, 3e-30,
      0.1 + 0.2, 1 / 3, 0.30000000000000004, 99999999999.995, 4.35, 1.005, 2.675, 0.045, 1234.5, 1235.75, -1234.5, -0.005, -0, 0];
    for (let i = 0; i < 3000; i++) vals.push(Math.round(rnd() * 1e9) / 10 ** Math.floor(rnd() * 8), rnd() * 10 ** Math.floor(rnd() * 12));
    for (const a of vals) for (const r of [0.1, 0.07, 0.13, 1e-9, 0.123456789, 5, 0.0049999, 0.005]) for (const d of [0, 0.07, 1e-9]) {
      let g: number, e: number;
      try { g = mulFloorMoney(a, r, d); e = oracle(a, r, d); } catch (err) { bad.push(`THROW ${a} ${r} ${d} ${err}`); continue; }
      if (Object.is(g, e) || g === e) continue;
      if (bad.length < 15) bad.push(`${a} ${r} ${d} got ${g} exp ${e}`);
    }
    expect(bad).toEqual([]);
  });
});
