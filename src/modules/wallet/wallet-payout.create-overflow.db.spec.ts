import 'reflect-metadata';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { WalletTxReason } from '../../common/constants/wallet.constants';
import { ErrorCode } from '../../common/errors/error-codes';
import { DomainException } from '../../common/errors/domain.exceptions';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { PayoutRequest } from './entities/payout-request.entity';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletLedgerService } from './wallet-ledger.service';
import { WalletPayoutService } from './wallet-payout.service';

/**
 * Real Postgres: a withdrawal inside the DTO limit whose TWD value overflows payout_requests.fiat_amount
 * numeric(14,2) must be a 4xx (WALLET_AMOUNT_TOO_LARGE), never a QueryFailedError (500), and must leave the
 * wallet and payout table untouched.
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('payout create fiat overflow (real PG)', () => {
  let ds: DataSource;
  let ledger: WalletLedgerService;
  const bankInfo = { bankName: 'B', accountNumber: '1', accountName: 'N' };
  const actorOf = (id: string): AuthUser => ({ id, email: `${id}@x.io`, roles: [UserRole.BUYER], status: UserStatus.ACTIVE });
  const serviceWith = (usdPerTwd: number, peg = 1) =>
    new WalletPayoutService(
      ds.getRepository(PayoutRequest),
      ledger,
      { assertPin: async () => undefined } as never,
      { toUser: async () => undefined, toPayoutStaff: async () => undefined } as never,
      { info: () => undefined } as never,
      {} as never,
      { getLatestRates: async () => ({ rates: { USD: usdPerTwd } }) } as never,
      { getPointUsdValue: async () => peg } as never,
      { assertAllowed: async () => undefined, lockAndAssertFrequency: async () => undefined } as never,
    );
  const fund = (userId: string, amount: string) =>
    ledger.credit({ userId, amount, reason: WalletTxReason.ADJUST, refType: 'test', refId: randomUUID() } as never);

  beforeAll(async () => {
    ds = await openScratchDb('t_payout_overflow', {
      entities: [Wallet, WalletTransaction, PayoutRequest],
      synchronize: true,
    });
    ledger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
  }, 30000);
  afterAll(async () => {
    if (ds) await dropScratchDb(ds);
  });

  it('999999999999.99 at 0.031 USD/TWD: 400 WALLET_AMOUNT_TOO_LARGE, wallet untouched, no payout row', async () => {
    const user = randomUUID();
    await fund(user, '100.00');
    const err = await serviceWith(0.031)
      .create(actorOf(user), { amount: '999999999999.99', bankInfo, pin: '123456' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainException);
    expect((err as DomainException).code).toBe(ErrorCode.WALLET_AMOUNT_TOO_LARGE);
    expect((err as DomainException).getStatus()).toBe(400);
    const wallet = await ds.getRepository(Wallet).findOneByOrFail({ userId: user });
    expect(wallet.availableBalance).toBe('100.00');
    expect(wallet.frozenBalance).toBe('0.00');
    expect(await ds.getRepository(PayoutRequest).countBy({ userId: user })).toBe(0);
  });

  it('boundary: fiat exactly 999999999999.99 (rate 1) still fits the column and is frozen', async () => {
    const user = randomUUID();
    await fund(user, '999999999999.99');
    await serviceWith(1).create(actorOf(user), { amount: '999999999999.99', bankInfo, pin: '123456' });
    const row = await ds.getRepository(PayoutRequest).findOneByOrFail({ userId: user });
    expect(row.fiatAmount).toBe('999999999999.00'); // cut to whole TWD (MQ-07)
    const wallet = await ds.getRepository(Wallet).findOneByOrFail({ userId: user });
    expect(wallet.availableBalance).toBe('0.00');
    expect(wallet.frozenBalance).toBe('999999999999.99');
  });
  // fiat = amount * peg / usdPerTwd, cut to whole TWD; the column holds values below 1e12
  it.each([
    ['500000000000.00', 0.5, 1, 'REJECT'], // fiat is exactly 1e12
    ['499999999999.99', 0.5, 1, 'ACCEPT'], // fiat 999999999999.98
    ['999999999999.99', 0.1, 1, 'REJECT'], // fiat ~1e13
    ['999999999999.99', 0.2, 1, 'REJECT'], // fiat between 1e12 and 1e13
    ['999999999999.99', 0.99999999999999, 1, 'REJECT'], // fiat is just above 1e12
  ] as const)('amount %s rate %s peg %s: %s', async (amount, rate, peg, verdict) => {
    const user = randomUUID();
    await fund(user, verdict === 'ACCEPT' ? amount : '100.00');
    const call = serviceWith(rate, peg).create(actorOf(user), { amount, bankInfo, pin: '123456' });
    const wallet = () => ds.getRepository(Wallet).findOneByOrFail({ userId: user });
    if (verdict === 'REJECT') {
      const err = await call.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(DomainException);
      expect((err as DomainException).code).toBe(ErrorCode.WALLET_AMOUNT_TOO_LARGE);
      expect(await ds.getRepository(PayoutRequest).countBy({ userId: user })).toBe(0);
      const w = await wallet();
      expect(w.availableBalance).toBe('100.00');
      expect(w.frozenBalance).toBe('0.00');
    } else {
      await call;
      expect(await ds.getRepository(PayoutRequest).countBy({ userId: user })).toBe(1);
      expect((await wallet()).frozenBalance).toBe(amount);
    }
  });
});
