import { WalletBalanceNonNegativeCheck1724500000000 } from './migrations/1724500000000-WalletBalanceNonNegativeCheck';

describe('WalletBalanceNonNegativeCheck migration (M14)', () => {
  const run = async (dir: 'up' | 'down') => {
    const sql: string[] = [];
    await new WalletBalanceNonNegativeCheck1724500000000()[dir]({
      query: async (q: string) => void sql.push(q),
    } as never);
    return sql.join('\n');
  };

  it('up is guarded (idempotent) and adds a NOT VALID check on both balances', async () => {
    const sql = await run('up');
    expect(sql).toMatch(/IF to_regclass\('wallets'\) IS NULL THEN/);
    expect(sql).toMatch(/ELSIF NOT EXISTS \(\s*SELECT 1 FROM pg_constraint/);
    expect(sql).toMatch(/"available_balance" >= 0 AND "frozen_balance" >= 0\) NOT VALID/);
    expect(sql).not.toMatch(/\bDROP\b|\bDELETE\b|\bUPDATE\b/i);
  });

  it('down drops only that constraint, IF EXISTS', async () => {
    const sql = await run('down');
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS "chk_wallets_balances_non_negative"/);
  });
});
