import {
  WalletTxDirection,
  WalletTxReason,
} from '../../common/constants/wallet.constants';
import {
  WalletAmountInvalidException,
  WalletInsufficientBalanceException,
  WalletNotFoundException,
} from '../../common/errors/domain.exceptions';
import { WalletTransaction } from './entities/wallet-transaction.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletLedgerService } from './wallet-ledger.service';

type W = {
  id: string;
  userId: string;
  availableBalance: string;
  frozenBalance: string;
  currency: string;
};

/** In-memory EntityManager covering exactly what WalletLedgerService touches. */
function makeEnv(
  initial: Record<string, [string, string]> = {},
  opts: { rollback?: boolean } = {},
) {
  const wallets = new Map<string, W>();
  for (const [userId, [a, f]] of Object.entries(initial)) {
    wallets.set(userId, {
      id: `w-${userId}`,
      userId,
      availableBalance: a,
      frozenBalance: f,
      currency: 'PTS',
    });
  }
  const txs: Array<Record<string, unknown>> = [];
  const locks: string[] = [];
  const lockModes: string[] = [];

  const walletRepo = {
    findOne: async ({ where }: { where: { userId: string } }) =>
      wallets.get(where.userId) ?? null,
    create: (v: Partial<W>) => ({ id: `w-${v.userId}`, ...v }) as W,
    save: async (w: W) => {
      wallets.set(w.userId, w);
      return w;
    },
    createQueryBuilder: () => {
      let uid = '';
      const qb = {
        setLock: (mode: string) => {
          lockModes.push(mode);
          return qb;
        },
        where: (_s: string, p: { userId: string }) => {
          uid = p.userId;
          return qb;
        },
        getOne: async () => {
          locks.push(uid);
          return wallets.get(uid) ?? null;
        },
      };
      return qb;
    },
  };
  const txRepo = {
    create: (v: Record<string, unknown>) => v,
    save: async (v: Record<string, unknown>) => {
      txs.push(v);
      return v;
    },
  };
  const em: Record<string, unknown> = {
    getRepository: (e: unknown) =>
      e === Wallet ? walletRepo : e === WalletTransaction ? txRepo : null,
  };
  let failAt = Infinity;
  em.transaction = async (fn: (m: unknown) => Promise<unknown>) => {
    // Snapshot for rollback to prove atomicity of multi-step operations.
    const snap = JSON.stringify([...wallets.entries()]);
    const txLen = txs.length;
    try {
      return await fn(em);
    } catch (e) {
      if (opts.rollback === false) throw e;
      wallets.clear();
      for (const [k, v] of JSON.parse(snap) as Array<[string, W]>)
        wallets.set(k, v);
      txs.length = txLen;
      throw e;
    }
  };
  const origSave = txRepo.save;
  txRepo.save = async (v) => {
    if (txs.length >= failAt) throw new Error('boom');
    return origSave(v);
  };
  const service = new WalletLedgerService(
    { manager: em } as never,
    { manager: em } as never,
  );
  return {
    service,
    wallets,
    txs,
    locks,
    lockModes,
    failTxAfter: (n: number) => (failAt = n),
  };
}

const base = { reason: WalletTxReason.P2P } as const;

describe('WalletLedgerService behaviour', () => {
  it('credit adds to available and records an IN row with the post-balance', async () => {
    const { service, wallets, txs } = makeEnv({ u1: ['10.00', '0.00'] });
    await service.credit({ userId: 'u1', amount: '5.5', ...base });
    expect(wallets.get('u1')!.availableBalance).toBe('15.50');
    expect(txs[0]).toMatchObject({
      direction: WalletTxDirection.IN,
      amount: '5.50',
      availableAfter: '15.50',
    });
  });

  it('credit creates the wallet on first use', async () => {
    const { service, wallets } = makeEnv();
    await service.credit({ userId: 'new', amount: 3, ...base });
    expect(wallets.get('new')!.availableBalance).toBe('3.00');
  });

  it('debit below zero throws and leaves balance and ledger untouched', async () => {
    const { service, wallets, txs } = makeEnv({ u1: ['5.00', '0.00'] });
    await expect(
      service.debitAvailable({ userId: 'u1', amount: '5.01', ...base }),
    ).rejects.toBeInstanceOf(WalletInsufficientBalanceException);
    expect(wallets.get('u1')!.availableBalance).toBe('5.00');
    expect(txs).toHaveLength(0);
  });

  it('debit of the exact balance is allowed (boundary) and leaves 0.00', async () => {
    const { service, wallets } = makeEnv({ u1: ['5.00', '0.00'] });
    await service.debitAvailable({ userId: 'u1', amount: '5.00', ...base });
    expect(wallets.get('u1')!.availableBalance).toBe('0.00');
  });

  it('debit with freeze moves funds to frozen, total conserved', async () => {
    const { service, wallets } = makeEnv({ u1: ['10.00', '1.00'] });
    await service.debitAvailable({
      userId: 'u1',
      amount: '4',
      freeze: true,
      ...base,
    });
    const w = wallets.get('u1')!;
    expect([w.availableBalance, w.frozenBalance]).toEqual(['6.00', '5.00']);
  });

  it('debit on a missing wallet throws WalletNotFound', async () => {
    const { service } = makeEnv();
    await expect(
      service.debitAvailable({ userId: 'ghost', amount: 1, ...base }),
    ).rejects.toBeInstanceOf(WalletNotFoundException);
  });

  it('releaseFrozen moves frozen back to available; cannot exceed frozen', async () => {
    const { service, wallets } = makeEnv({ u1: ['1.00', '3.00'] });
    await service.releaseFrozen({ userId: 'u1', amount: '3', ...base });
    expect([
      wallets.get('u1')!.availableBalance,
      wallets.get('u1')!.frozenBalance,
    ]).toEqual(['4.00', '0.00']);
    await expect(
      service.releaseFrozen({ userId: 'u1', amount: '0.01', ...base }),
    ).rejects.toBeInstanceOf(WalletInsufficientBalanceException);
  });

  it('completeFrozen drops frozen only (available unchanged)', async () => {
    const { service, wallets } = makeEnv({ u1: ['7.00', '2.00'] });
    await service.completeFrozen({ userId: 'u1', amount: '2', ...base });
    expect([
      wallets.get('u1')!.availableBalance,
      wallets.get('u1')!.frozenBalance,
    ]).toEqual(['7.00', '0.00']);
    await expect(
      service.completeFrozen({ userId: 'u1', amount: '1', ...base }),
    ).rejects.toBeInstanceOf(WalletInsufficientBalanceException);
  });

  it('transferP2P is double-entry: total conserved, shared refId, opposite directions', async () => {
    const { service, wallets, txs } = makeEnv({
      a: ['10.00', '0.00'],
      b: ['1.00', '0.00'],
    });
    const { outTx, inTx } = await service.transferP2P({
      fromUserId: 'a',
      toUserId: 'b',
      amount: '2.5',
    });
    expect(wallets.get('a')!.availableBalance).toBe('7.50');
    expect(wallets.get('b')!.availableBalance).toBe('3.50');
    expect(outTx).toMatchObject({ direction: WalletTxDirection.OUT });
    expect(inTx).toMatchObject({ direction: WalletTxDirection.IN });
    expect(outTx.refId).toBe(inTx.refId);
    expect(txs).toHaveLength(2);
  });

  it('transferP2P locks wallets in a deterministic (sorted) order regardless of direction', async () => {
    const e1 = makeEnv({ a: ['10.00', '0'], b: ['10.00', '0'] });
    await e1.service.transferP2P({ fromUserId: 'a', toUserId: 'b', amount: 1 });
    const e2 = makeEnv({ a: ['10.00', '0'], b: ['10.00', '0'] });
    await e2.service.transferP2P({ fromUserId: 'b', toUserId: 'a', amount: 1 });
    expect(e1.locks.slice(0, 2)).toEqual(['a', 'b']);
    expect(e2.locks.slice(0, 2)).toEqual(['a', 'b']);
  });

  it('transferP2P with insufficient funds changes nothing', async () => {
    const { service, wallets, txs } = makeEnv({
      a: ['1.00', '0.00'],
      b: ['0.00', '0.00'],
    });
    await expect(
      service.transferP2P({ fromUserId: 'a', toUserId: 'b', amount: 2 }),
    ).rejects.toBeInstanceOf(WalletInsufficientBalanceException);
    expect(wallets.get('a')!.availableBalance).toBe('1.00');
    expect(wallets.get('b')!.availableBalance).toBe('0.00');
    expect(txs).toHaveLength(0);
  });

  it('transferP2P rolls back the debit when the credit step fails', async () => {
    const env = makeEnv({ a: ['10.00', '0.00'], b: ['0.00', '0.00'] });
    env.failTxAfter(1); // first tx row (OUT) saves, second (IN) throws
    await expect(
      env.service.transferP2P({ fromUserId: 'a', toUserId: 'b', amount: 4 }),
    ).rejects.toThrow('boom');
    expect(env.wallets.get('a')!.availableBalance).toBe('10.00');
    expect(env.wallets.get('b')!.availableBalance).toBe('0.00');
    expect(env.txs).toHaveLength(0);
  });

  it('amounts are normalised to 2 decimals (rounding of sub-cent input)', async () => {
    const { service, wallets } = makeEnv({ u1: ['0.00', '0.00'] });
    await service.credit({ userId: 'u1', amount: '0.1', ...base });
    await service.credit({ userId: 'u1', amount: '0.2', ...base });
    expect(wallets.get('u1')!.availableBalance).toBe('0.30');
  });

  it('every wallet read in a mutation takes a pessimistic write lock', async () => {
    const { service, lockModes } = makeEnv({ u1: ['5.00', '5.00'] });
    await service.credit({ userId: 'u1', amount: 1, ...base });
    await service.debitAvailable({ userId: 'u1', amount: 1, ...base });
    await service.releaseFrozen({ userId: 'u1', amount: 1, ...base });
    await service.completeFrozen({ userId: 'u1', amount: 1, ...base });
    expect(lockModes).toHaveLength(4);
    expect(new Set(lockModes)).toEqual(new Set(['pessimistic_write']));
  });

  it('releaseFrozen records IN and completeFrozen records OUT', async () => {
    const { service, txs } = makeEnv({ u1: ['0.00', '5.00'] });
    await service.releaseFrozen({ userId: 'u1', amount: 1, ...base });
    await service.completeFrozen({ userId: 'u1', amount: 1, ...base });
    expect(txs.map((t) => t.direction)).toEqual([
      WalletTxDirection.IN,
      WalletTxDirection.OUT,
    ]);
  });
});

describe('WalletLedgerService amount guard', () => {
  const bad: Array<[string, number | string]> = [
    ['negative', -5],
    ['negative string', '-0.01'],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['-Infinity', -Infinity],
    ['non-numeric string', 'abc'],
    ['undefined', undefined as unknown as number],
  ];

  it.each(bad)(
    'rejects %s for every mutation and leaves state untouched',
    async (_n, amount) => {
      const { service, wallets, txs } = makeEnv({
        u1: ['100.00', '10.00'],
        u2: ['1.00', '0.00'],
      });
      const before = JSON.stringify([...wallets.entries()]);
      const ops = [
        () => service.credit({ userId: 'u1', amount, ...base }),
        () => service.debitAvailable({ userId: 'u1', amount, ...base }),
        () =>
          service.debitAvailable({
            userId: 'u1',
            amount,
            freeze: true,
            ...base,
          }),
        () => service.releaseFrozen({ userId: 'u1', amount, ...base }),
        () => service.completeFrozen({ userId: 'u1', amount, ...base }),
        () => service.transferP2P({ fromUserId: 'u1', toUserId: 'u2', amount }),
      ];
      for (const op of ops) {
        await expect(op()).rejects.toBeInstanceOf(WalletAmountInvalidException);
      }
      expect(JSON.stringify([...wallets.entries()])).toBe(before);
      expect(txs).toHaveLength(0);
    },
  );

  it('does not create a wallet for an unknown user when the amount is invalid', async () => {
    const { service, wallets } = makeEnv();
    await expect(
      service.credit({ userId: 'new', amount: NaN, ...base }),
    ).rejects.toBeInstanceOf(WalletAmountInvalidException);
    expect(wallets.size).toBe(0);
  });

  it('maps to HTTP 400', () => {
    expect(new WalletAmountInvalidException().getStatus()).toBe(400);
  });

  it('still accepts zero (commission can round to 0.00 points) and sub-cent rounds to 0.00', async () => {
    const { service, wallets } = makeEnv({ u1: ['5.00', '0.00'] });
    await service.credit({ userId: 'u1', amount: 0, ...base });
    await service.credit({ userId: 'u1', amount: 0.004, ...base });
    expect(wallets.get('u1')!.availableBalance).toBe('5.00');
  });

  it("accepts numeric strings like '1e3' as before", async () => {
    const { service, wallets } = makeEnv({ u1: ['0.00', '0.00'] });
    await service.credit({ userId: 'u1', amount: '1e3', ...base });
    expect(wallets.get('u1')!.availableBalance).toBe('1000.00');
  });
});

describe('WalletLedgerService guard ordering (no rollback safety net)', () => {
  const base2 = { reason: WalletTxReason.P2P } as const;

  it('invalid amounts are rejected before any wallet is created, read or locked', async () => {
    const env = makeEnv({}, { rollback: false });
    await expect(
      env.service.credit({ userId: 'new', amount: NaN, ...base2 }),
    ).rejects.toBeInstanceOf(WalletAmountInvalidException);
    await expect(
      env.service.transferP2P({ fromUserId: 'a', toUserId: 'b', amount: -1 }),
    ).rejects.toBeInstanceOf(WalletAmountInvalidException);
    for (const op of [
      () => env.service.debitAvailable({ userId: 'x', amount: -1, ...base2 }),
      () => env.service.releaseFrozen({ userId: 'x', amount: NaN, ...base2 }),
      () => env.service.completeFrozen({ userId: 'x', amount: -1, ...base2 }),
    ]) {
      await expect(op()).rejects.toBeInstanceOf(WalletAmountInvalidException);
    }
    expect(env.wallets.size).toBe(0);
    expect(env.locks).toHaveLength(0);
    expect(env.txs).toHaveLength(0);
  });

  it('pins accepted coercion: whitespace-padded numeric strings are valid', async () => {
    const { service, wallets } = makeEnv({ u1: ['0.00', '0.00'] });
    await service.credit({ userId: 'u1', amount: ' 5 ', ...base2 });
    expect(wallets.get('u1')!.availableBalance).toBe('5.00');
  });
});
