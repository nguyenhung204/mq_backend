import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { PayoutRequest } from '../../modules/wallet/entities/payout-request.entity';
import { Wallet } from '../../modules/wallet/entities/wallet.entity';
import { WalletTransaction } from '../../modules/wallet/entities/wallet-transaction.entity';
import { WalletLedgerService } from '../../modules/wallet/wallet-ledger.service';
import { WalletPayoutService } from '../../modules/wallet/wallet-payout.service';
import { MONEY_ENTITIES, adminActor } from '../../modules/wallet/wallet-money.fixture';

// usage: node -r ts-node/register/transpile-only wallet-l1-kill-child.ts <schema> <payoutId> <K1|K2|K3>
// K1: hang inside the gateway call (order may be at the bank).  K2: gateway paid, hang INSIDE the open settlement tx (row lock held).
// K3: hang right after the claim lock, before the claim commits.
(async () => {
  const [schema, payoutId, mode] = process.argv.slice(2);
  const ds = new DataSource({
    type: 'postgres',
    url: process.env.TEST_DB_URL,
    schema,
    entities: MONEY_ENTITIES,
    extra: { max: 4, application_name: `wallet-l1-kill-child-${mode}`, options: `-c search_path=${schema},public` },
  } as never);
  await ds.initialize();
  const ledger = new WalletLedgerService(ds.getRepository(Wallet), ds.getRepository(WalletTransaction));
  const noop = async () => undefined;
  const never = new Promise<never>(() => undefined);
  const gateway = {
    transfer: async (i: { payoutId: string }) => {
      if (mode === 'K1') {
        console.log('READY');
        await never;
      }
      return { success: true, gatewayRef: `REF-${i.payoutId.slice(0, 8)}` };
    },
  };
  const svc = new WalletPayoutService(
    ds.getRepository(PayoutRequest),
    ledger,
    { assertPin: noop } as never,
    { toUser: noop, toPayoutStaff: noop } as never,
    { info: () => undefined, error: () => undefined } as never,
    gateway as never,
    { getLatestRates: async () => ({ rates: { USD: 1 / 32 } }) } as never,
    { getPointUsdValue: async () => 0.99999 } as never,
    // MQ-05 limits are not under test here (withdraw-policy.db.spec covers them)
    { assertAllowed: async () => undefined, lockAndAssertFrequency: async () => undefined } as never,
  );
  if (mode === 'K2') {
    const real = ledger.completeFrozen.bind(ledger);
    (ledger as any).completeFrozen = async (...a: Parameters<typeof real>) => {
      const r = await real(...a);
      console.log('READY');
      await never; // tx still open, payout row + wallet row locked
      return r;
    };
  }
  if (mode === 'K3') {
    const real = (svc as any).lockPayout.bind(svc);
    (svc as any).lockPayout = async (...a: unknown[]) => {
      const r = await real(...a);
      console.log('READY');
      await never; // claim tx open, status not yet changed
      return r;
    };
  }
  svc.process(adminActor(), payoutId).catch((e) => console.log('ERR ' + (e as Error).message));
})();
