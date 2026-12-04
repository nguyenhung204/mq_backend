import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { ErrorCode } from '../../common/errors/error-codes';
import { DomainException } from '../../common/errors/domain.exceptions';
import { AuthUser } from '../auth/strategies/jwt.strategy';
import { WalletPayoutService } from './wallet-payout.service';

/**
 * payout_requests.fiat_amount is numeric(14,2). A withdrawal inside the DTO limit
 * (999999999999.99 points) converts to ~3.2e13 TWD, which used to overflow the column
 * and surface as a 500. The conversion must be checked before any write.
 */
describe('WalletPayoutService.create fiat overflow', () => {
  const actor: AuthUser = {
    id: 'u1',
    email: 'u1@x.io',
    roles: [UserRole.BUYER],
    status: UserStatus.ACTIVE,
  };
  const bankInfo = { bankName: 'B', accountNumber: '1', accountName: 'N' };

  function build(usdPerTwd: number) {
    const saved: unknown[] = [];
    const em = {
      getRepository: () => ({
        create: (x: unknown) => x,
        save: async (x: Record<string, unknown>) => {
          saved.push(x);
          return { id: 'p1', ...x };
        },
      }),
    };
    const transaction = jest.fn(async (fn: (m: unknown) => unknown) => fn(em));
    const ledger = {
      ensureWallet: jest.fn().mockResolvedValue(undefined),
      debitAvailable: jest.fn().mockResolvedValue(undefined),
    };
    const service = new WalletPayoutService(
      { manager: { transaction } } as never,
      ledger as never,
      { assertPin: jest.fn().mockResolvedValue(undefined) } as never,
      { toUser: jest.fn().mockResolvedValue(undefined), toPayoutStaff: jest.fn().mockResolvedValue(undefined) } as never,
      { info: jest.fn() } as never,
      {} as never,
      { getLatestRates: jest.fn().mockResolvedValue({ rates: { USD: usdPerTwd } }) } as never,
      { getPointUsdValue: jest.fn().mockResolvedValue(1) } as never,
      { assertAllowed: jest.fn(), lockAndAssertFrequency: jest.fn() } as never,
    );
    return { service, transaction, ledger, saved };
  }

  it('rejects an amount whose fiat conversion exceeds numeric(14,2) with a 4xx code, before any write', async () => {
    const { service, transaction, ledger, saved } = build(0.031);
    const err = await service
      .create(actor, { amount: '999999999999.99', bankInfo, pin: '123456' })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DomainException);
    expect((err as DomainException).getStatus()).toBe(400);
    expect((err as DomainException).code).toBe(ErrorCode.WALLET_AMOUNT_TOO_LARGE);
    expect(transaction).not.toHaveBeenCalled();
    expect(ledger.debitAvailable).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it('still accepts the largest amount whose fiat value fits the column', async () => {
    // rate 1 USD per TWD, peg 1: fiat == points
    const { service, ledger, saved } = build(1);
    await service.create(actor, { amount: '999999999999.99', bankInfo, pin: '123456' });
    expect(saved).toHaveLength(1);
    expect((saved[0] as { fiatAmount: string }).fiatAmount).toBe('999999999999.00'); // cut to whole TWD (MQ-07)
    expect(ledger.debitAvailable).toHaveBeenCalledTimes(1);
  });
});
