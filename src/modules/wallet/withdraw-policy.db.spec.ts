import { randomUUID } from 'crypto';
import { PayoutRequestStatus } from '../../common/constants/wallet.constants';
import { seedRegionClock } from '../regions/region-clock';
import { SETTING_DEFS, SettingKey } from '../settings/settings.registry';
import { PayoutRequest } from './entities/payout-request.entity';
import { actorOf, balances, closeMoneyEnv, code, fund, MoneyEnv, openMoneyEnv } from './wallet-money.fixture';
import { WalletPayoutService } from './wallet-payout.service';
import { WithdrawPolicy } from './withdraw-policy';

/**
 * MQ-05 (real PG): amounts are multiples of 1000 and at least the admin minimum; at most 2 requests per calendar
 * month and 14 days apart (both admin settings), every status counts, calendar of the account's region.
 */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
const BANK = { bankName: 'B', accountNumber: '1', accountName: 'N' };
const at = (iso: string) => new Date(iso);

(RUN_DB ? describe : describe.skip)('MQ-05 withdrawal limits', () => {
  let env: MoneyEnv;
  let policy: WithdrawPolicy;
  let payouts: WalletPayoutService;
  let settings: Partial<Record<SettingKey, number>> = {};
  const assertPin = jest.fn().mockResolvedValue(undefined);

  beforeAll(async () => {
    env = await openMoneyEnv('t_withdraw_policy');
    await env.ds.query(`CREATE TABLE users (id uuid PRIMARY KEY, region_code varchar(8) NOT NULL)`);
    policy = new WithdrawPolicy(
      env.ds,
      { get: async (k: SettingKey) => settings[k] ?? SETTING_DEFS[k].default } as never,
      { clockFor: async (c: string) => seedRegionClock(c) } as never,
    );
    payouts = new WalletPayoutService(
      env.ds.getRepository(PayoutRequest),
      env.ledger,
      { assertPin } as never,
      env.notify as never,
      env.audit as never,
      env.gateway as never,
      policy,
    );
  }, 60000);
  afterAll(() => closeMoneyEnv(env));
  beforeEach(() => {
    settings = {};
    assertPin.mockClear();
  });

  async function member(region = 'TW', points = '100000.00') {
    const id = randomUUID();
    await env.ds.query(`INSERT INTO users (id, region_code) VALUES ($1, $2)`, [id, region]);
    await fund(env, id, points);
    return id;
  }
  const past = (userId: string, iso: string, status = PayoutRequestStatus.COMPLETED) =>
    env.ds.query(
      `INSERT INTO payout_requests (user_id, amount, bank_info, status, created_at) VALUES ($1, '1000.00', '{}', $2, $3)`,
      [userId, status, iso],
    );
  const request = (userId: string, amount: string) =>
    code(payouts.create(actorOf(userId), { amount, bankInfo: BANK, pin: '123456' }));
  const count = (userId: string) => env.ds.getRepository(PayoutRequest).countBy({ userId });

  it('1500 is refused, 2000 goes through; the PIN is not asked for a refused amount', async () => {
    const u = await member();
    expect(await request(u, '1500.00')).toBe('WALLET_WITHDRAW_NOT_MULTIPLE');
    expect(assertPin).not.toHaveBeenCalled();
    expect(await request(u, '2000.00')).toBe('OK');
    expect(await balances(env, u)).toEqual({ avail: '98000.00', frozen: '2000.00' });
  });

  it('below the admin minimum is refused; there is no maximum besides the balance', async () => {
    settings = { withdrawMinPoints: 5000 };
    const u = await member();
    expect(await request(u, '4000.00')).toBe('WALLET_WITHDRAW_BELOW_MIN');
    expect(await request(u, '101000.00')).toBe('WALLET_INSUFFICIENT_BALANCE');
    expect(await count(u)).toBe(0);
    expect(await request(u, '100000.00')).toBe('OK');
  });

  it('14 calendar days apart: asked on day 1, day 14 is refused, day 15 is allowed', async () => {
    const u = await member();
    await past(u, '2026-10-01T15:00:00Z'); // 23:00 on 1 Oct in Taiwan
    expect(await policy.rules(u, at('2026-10-10T04:00:00Z'))).toMatchObject({ blockedBy: 'GAP', nextAllowedDate: '2026-10-15' });
    expect((await policy.rules(u, at('2026-10-14T15:59:00Z'))).blockedBy).toBe('GAP');
    expect(await policy.rules(u, at('2026-10-14T16:00:00Z'))).toMatchObject({ blockedBy: null, nextAllowedDate: null }); // 00:00 on 15 Oct
    await expect(policy.assertAllowed(u, 100_000n, at('2026-10-10T04:00:00Z'))).rejects.toMatchObject({ code: 'WALLET_WITHDRAW_TOO_SOON' });
  });

  it('the third request of a month is refused, rejected ones counted, failed transfers not; the next month opens', async () => {
    const u = await member();
    await past(u, '2026-10-01T04:00:00Z', PayoutRequestStatus.REJECTED);
    await past(u, '2026-10-29T04:00:00Z', PayoutRequestStatus.PAY_FAILED);
    // the failed one yesterday takes no slot and starts no 14-day gap
    expect(await policy.rules(u, at('2026-10-30T04:00:00Z'))).toMatchObject({ usedThisMonth: 1, blockedBy: null, nextAllowedDate: null });
    await past(u, '2026-10-15T04:00:00Z', PayoutRequestStatus.REJECTED);
    expect(await policy.rules(u, at('2026-10-30T04:00:00Z'))).toMatchObject({ usedThisMonth: 2, blockedBy: 'MONTH', nextAllowedDate: '2026-11-01' });
    await expect(policy.assertAllowed(u, 100_000n, at('2026-10-30T04:00:00Z'))).rejects.toMatchObject({ code: 'WALLET_WITHDRAW_MONTHLY_LIMIT' });
    expect(await policy.rules(u, at('2026-11-01T04:00:00Z'))).toMatchObject({ usedThisMonth: 0, blockedBy: null });
  });

  it('month and days follow the region: 00:30 on 1 Dec in Taiwan is still November in Vietnam', async () => {
    const [tw, vn] = [await member('TW'), await member('VN')];
    for (const u of [tw, vn]) await past(u, '2026-11-30T16:30:00Z');
    const now = at('2026-12-20T04:00:00Z');
    expect((await policy.rules(tw, now)).usedThisMonth).toBe(1);
    expect((await policy.rules(vn, now)).usedThisMonth).toBe(0);
    expect((await policy.rules(tw, at('2026-12-01T04:00:00Z'))).nextAllowedDate).toBe('2026-12-15');
    expect((await policy.rules(vn, at('2026-12-01T04:00:00Z'))).nextAllowedDate).toBe('2026-12-14');
  });

  it('the gap and the monthly number follow the settings', async () => {
    settings = { withdrawMinGapDays: 0, withdrawMaxPerMonth: 3 };
    const u = await member();
    expect([await request(u, '1000.00'), await request(u, '1000.00'), await request(u, '1000.00'), await request(u, '1000.00')]).toEqual([
      'OK',
      'OK',
      'OK',
      'WALLET_WITHDRAW_MONTHLY_LIMIT',
    ]);
  });

  it('parallel requests of one account: only one passes', async () => {
    for (let i = 0; i < 10; i++) {
      const u = await member();
      const res = await Promise.all([request(u, '1000.00'), request(u, '1000.00'), request(u, '1000.00')]);
      expect(res.sort()).toEqual(['OK', 'WALLET_WITHDRAW_TOO_SOON', 'WALLET_WITHDRAW_TOO_SOON']);
      expect(await count(u)).toBe(1);
      expect(await balances(env, u)).toEqual({ avail: '99000.00', frozen: '1000.00' });
    }
  });
});
