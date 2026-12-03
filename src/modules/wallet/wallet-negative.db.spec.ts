import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import {
  MoneyEnv,
  actorOf,
  adminActor,
  balances,
  closeMoneyEnv,
  code,
  fund,
  globalViolations,
  openMoneyEnv,
  withdraw,
} from './wallet-money.fixture';
import { WalletService } from './wallet.service';

/** MQ-04 acceptance, real Postgres: the ticket's own numbers (wallet 50, clawback 120, +100). */
const RUN_DB = Boolean(process.env.TEST_DB_URL);
(RUN_DB ? describe : describe.skip)(
  'negative wallet after a clawback (MQ-04, real PG)',
  () => {
    jest.setTimeout(60000);
    let env: MoneyEnv;
    const attempts = {
      begin: jest.fn().mockResolvedValue(1),
      finish: jest.fn(),
    };
    let p2p: WalletService;

    beforeAll(async () => {
      env = await openMoneyEnv('t_wallet_negative');
      p2p = new WalletService(
        env.ledger,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { toUser: jest.fn() } as never,
        { info: jest.fn(), warn: jest.fn(), error: jest.fn() } as never,
        {} as never,
        {} as never,
        {} as never,
        attempts as never,
      );
    });
    afterAll(() => closeMoneyEnv(env));

    const clawback = (userId: string, amount: string) =>
      env.ledger.debitAvailable({
        userId,
        amount,
        reason: WalletTxReason.REFERRAL,
        meta: { reversal: true },
        allowNegative: true,
      });

    /** wallet 50, clawback 120 -> -70 */
    const inDebt = async () => {
      const u = randomUUID();
      await fund(env, u, '50.00');
      await clawback(u, '120.00');
      return u;
    };

    it('wallet 50, clawback 120: balance -70 with one 120 transaction', async () => {
      const u = await inDebt();
      expect((await balances(env, u)).avail).toBe('-70.00');
      const txs = await env.ds.query(
        `SELECT amount::text AS amount, available_after::text AS after FROM wallet_transactions WHERE user_id = $1 AND direction = 'OUT'`,
        [u],
      );
      expect(txs).toEqual([{ amount: '120.00', after: '-70.00' }]);
    });

    it('at -70: withdraw, P2P (before the PIN check) and an admin debit are refused, nothing moves', async () => {
      const u = await inDebt();
      expect(await code(withdraw(env, u, '10.00'))).toBe(
        'WALLET_NEGATIVE_BALANCE',
      );
      expect(
        await code(
          p2p.transfer(actorOf(u), {
            userId: randomUUID(),
            amount: '10',
            pin: '000000',
          }),
        ),
      ).toBe('WALLET_NEGATIVE_BALANCE');
      expect(attempts.begin).not.toHaveBeenCalled();
      expect(
        await code(
          env.ledger.transferP2P({
            fromUserId: u,
            toUserId: randomUUID(),
            amount: '10.00',
          }),
        ),
      ).toBe('WALLET_NEGATIVE_BALANCE');
      expect(
        await code(
          env.adjust.adjust(adminActor(), {
            userId: u,
            amount: '-10.00',
            note: 'x',
          }),
        ),
      ).toBe('WALLET_NEGATIVE_BALANCE');
      expect(await balances(env, u)).toEqual({
        avail: '-70.00',
        frozen: '0.00',
      });
    });

    it('at -70: +100 commission gives 30; a received transfer and an admin credit cover the debt too', async () => {
      const u = await inDebt();
      await env.ledger.credit({
        userId: u,
        amount: '100.00',
        reason: WalletTxReason.REFERRAL,
      });
      expect((await balances(env, u)).avail).toBe('30.00');

      const v = await inDebt();
      const sender = randomUUID();
      await fund(env, sender, '40.00');
      await env.ledger.transferP2P({
        fromUserId: sender,
        toUserId: v,
        amount: '40.00',
      });
      expect((await balances(env, v)).avail).toBe('-30.00');
      await env.adjust.adjust(adminActor(), {
        userId: v,
        amount: '30.00',
        note: 'x',
      });
      expect((await balances(env, v)).avail).toBe('0.00');
    });

    it('a withdrawal already pending when the wallet goes negative: rejecting it returns the points, which cover the debt', async () => {
      const u = randomUUID();
      await fund(env, u, '100.00');
      const payoutId = await withdraw(env, u, '100.00');
      await clawback(u, '120.00');
      expect(await balances(env, u)).toEqual({
        avail: '-120.00',
        frozen: '100.00',
      });
      await env.payouts.reject(adminActor(), payoutId, 'no');
      expect(await balances(env, u)).toEqual({
        avail: '-20.00',
        frozen: '0.00',
      });
    });

    it('balance still equals the sum of transactions (only snapshot/commission-link rules aside)', async () => {
      const wrong = (await globalViolations(env.ds)).filter((v) =>
        /^I[123]/.test(v),
      );
      expect(wrong).toEqual([]);
    });
  },
);
