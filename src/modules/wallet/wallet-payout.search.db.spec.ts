import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../common/testing/scratch-db';
import { User } from '../users/entities/user.entity';
import { PayoutRequest } from './entities/payout-request.entity';
import { Wallet } from './entities/wallet.entity';
import { WalletPayoutService } from './wallet-payout.service';

/** Admin payout queue (real PG): search joins users, and with paging that join used to answer 500. */
const RUN_DB = Boolean(process.env.TEST_DB_URL);

(RUN_DB ? describe : describe.skip)('admin payout queue search', () => {
  let ds: DataSource;
  let payouts: WalletPayoutService;

  beforeAll(async () => {
    ds = await openScratchDb('t_payout_search', {
      entities: [User, PayoutRequest, Wallet],
      synchronize: true,
    });
    // listAdmin only touches the repository
    const Service = WalletPayoutService as unknown as new (
      repo: unknown,
    ) => WalletPayoutService;
    payouts = new Service(ds.getRepository(PayoutRequest));
  }, 60000);
  afterAll(() => dropScratchDb(ds));

  async function member(email: string, fullName: string, createdAt: string) {
    const id = randomUUID();
    await ds
      .getRepository(User)
      .insert({ id, email, fullName, passwordHash: 'x', roles: [] });
    await ds.query(
      `INSERT INTO payout_requests (user_id, amount, bank_info, status, created_at) VALUES ($1, '1000.00', '{}', 'APPROVED', $2)`,
      [id, createdAt],
    );
    return id;
  }

  it('filters by email or name, newest first, one page at a time', async () => {
    const older = await member(
      'lan@shop.test',
      'Tran Lan',
      '2026-11-01T00:00:00Z',
    );
    const newer = await member(
      'minh@shop.test',
      'Le Minh',
      '2026-11-02T00:00:00Z',
    );
    const list = (q?: string, pageSize = 20) =>
      payouts.listAdmin({ page: 1, pageSize, q });

    expect((await list('lan@shop')).items.map((i) => i.userId)).toEqual([
      older,
    ]);
    // the approval screen needs the wallet as it is now (it can be negative after a refund); null without a wallet row
    expect((await list('lan@shop')).items[0].walletBalance).toBeNull();
    await ds.getRepository(Wallet).insert({ userId: older, availableBalance: '-250.00' as never });
    expect((await list('lan@shop')).items[0].walletBalance).toBe('-250.00');
    expect((await list('le minh')).items.map((i) => i.userId)).toEqual([newer]);
    expect((await list('nobody')).total).toBe(0);
    const both = await list('shop.test', 1);
    expect(both.total).toBe(2);
    expect(both.items.map((i) => i.userId)).toEqual([newer]);
    expect((await list()).items.map((i) => i.userId)).toEqual([newer, older]);
  });
});
