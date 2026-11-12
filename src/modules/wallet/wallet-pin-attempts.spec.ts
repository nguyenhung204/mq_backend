import {
  TooManyRequestsException,
  WalletPinInvalidException,
} from '../../common/errors/domain.exceptions';
import { AttemptLimiterService } from '../../infra/redis/attempt-limiter.service';
import { ShopsService } from '../shops/shops.service';
import { WalletService } from './wallet.service';

function limiter() {
  const store = new Map<string, string>();
  const redis: any = {
    get: async (k: string) => store.get(k) ?? null,
    set: async (k: string, v: string) => void store.set(k, v),
    del: async (...k: string[]) => k.forEach((x) => store.delete(x)),
    expire: async () => undefined,
    raw: {
      incr: async (k: string) => {
        const n = Number(store.get(k) ?? 0) + 1;
        store.set(k, String(n));
        return n;
      },
    },
  };
  return new AttemptLimiterService(redis, { warn: jest.fn() } as never);
}

describe('wallet PIN attempt counter is shared by transfers/withdraw and shop PIN checks (M13/N4)', () => {
  const users = {
    findByIdOrFail: jest.fn().mockResolvedValue({ id: 'u1', walletPinHash: 'good' }),
  };
  const password = { verify: jest.fn(async (_h: string, pin: string) => pin === '111111') };
  const build = () => {
    const attempts = limiter();
    const wallet = new WalletService(
      {} as never, users as never, password as never, {} as never, {} as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, attempts,
    );
    const shops = new ShopsService(
      {} as never, {} as never, {} as never, users as never, {} as never,
      {} as never, password as never, attempts,
    );
    return { wallet, shops };
  };

  it('assertPin: 5 wrong PINs lock the user; the correct PIN is then refused', async () => {
    const { wallet } = build();
    for (let i = 0; i < 5; i++)
      await expect(wallet.assertPin('u1', '000000')).rejects.toBeInstanceOf(
        WalletPinInvalidException,
      );
    password.verify.mockClear();
    await expect(wallet.assertPin('u1', '111111')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
    expect(password.verify).not.toHaveBeenCalled();
  });

  it('failures on bank-info/QR PIN checks count against the same budget as transfers', async () => {
    const { wallet, shops } = build();
    for (let i = 0; i < 3; i++)
      await expect((shops as any).assertWalletPin('u1', '000000')).rejects.toBeInstanceOf(
        WalletPinInvalidException,
      );
    for (let i = 0; i < 2; i++)
      await expect(wallet.assertPin('u1', '000000')).rejects.toBeInstanceOf(
        WalletPinInvalidException,
      );
    await expect((shops as any).assertWalletPin('u1', '111111')).rejects.toBeInstanceOf(
      TooManyRequestsException,
    );
  });

  it('a correct PIN resets the counter', async () => {
    const { wallet } = build();
    for (let i = 0; i < 4; i++)
      await expect(wallet.assertPin('u1', '000000')).rejects.toBeInstanceOf(
        WalletPinInvalidException,
      );
    await expect(wallet.assertPin('u1', '111111')).resolves.toBeUndefined();
    for (let i = 0; i < 4; i++)
      await expect(wallet.assertPin('u1', '000000')).rejects.toBeInstanceOf(
        WalletPinInvalidException,
      );
  });
});
