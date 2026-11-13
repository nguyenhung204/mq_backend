import 'reflect-metadata';
import * as path from 'path';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { dropScratchDb, openScratchDb } from '../../../common/testing/scratch-db';
import { FinanceCryptoService } from '../../finance/shared/finance-crypto.service';
import { WashTradingFlagService } from './wash-trading-flag.service';

/**
 * Real-Postgres check of the SQL the service builds (select lists, wildcard
 * ids, ON CONFLICT DO NOTHING) with encrypted bank_info. Gated: set
 * TEST_DB_URL to a throwaway database (schema is synchronized into it).
 */
const URL = process.env.TEST_DB_URL;
(URL ? describe : describe.skip)('WashTradingFlagService on real Postgres (N3)', () => {
  jest.setTimeout(120000);
  let ds: DataSource;
  beforeAll(async () => {
    new FinanceCryptoService({ getOrThrow: () => '33'.repeat(32) } as unknown as ConfigService);
    ds = await openScratchDb('t_wash_trading', {
      entities: [path.join(__dirname, '../../../**/*.entity.ts')],
      synchronize: true,
    });
  });
  afterAll(async () => {
    await dropScratchDb(ds, 't_wash_trading');
  });

  const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('flags a buyer whose payout account equals the seller upline account; once per order', async () => {
    const [buyer, seller, boss, shopId, orderId] = [U(1), U(2), U(3), U(10), U(20)];
    await ds.query('DELETE FROM wash_trading_flags');
    await ds.query('DELETE FROM mlm_closure');
    await ds.query('DELETE FROM payout_requests');
    await ds.query('DELETE FROM shops');
    await ds.getRepository('Shop').insert({
      id: shopId, ownerId: seller, name: 'S', taxId: 'T', countryCode: 'TW',
      documentUrl: 'https://x/d.webp', status: 'APPROVED',
    } as never);
    await ds.query(`INSERT INTO mlm_closure (ancestor_id, descendant_id, depth) VALUES ($1,$2,1)`, [boss, seller]);
    const repo = ds.getRepository('PayoutRequest');
    for (const [userId, acct] of [[buyer, '1234 5678 90'], [boss, '1234567890']] as const) {
      await repo.insert({
        userId, amount: '1.00', currency: 'PTS', status: 'PENDING', createdByPinVerified: true,
        bankInfo: { bankName: 'B', accountNumber: acct, accountName: 'N' },
      } as never);
    }
    const audit = { warn: jest.fn(), error: jest.fn() };
    const svc = new WashTradingFlagService(ds, audit as never);
    const payload = { orderId, buyerId: buyer, shopId, subtotal: '10.00' };

    const first = await svc.check(payload);
    expect(first.map((f) => f.rule)).toEqual(['SHARED_BANK_ACCOUNT']);
    expect(await svc.check(payload)).toEqual([]);
    const rows = await ds.query('SELECT rule, details FROM wash_trading_flags');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('1234567890');
    expect(audit.warn).toHaveBeenCalledTimes(1);
    // the stored payout bank_info really is ciphertext
    const raw = await ds.query('SELECT bank_info FROM payout_requests LIMIT 1');
    expect(JSON.stringify(raw)).not.toContain('1234');
  });

  it('N31: only uplines within 20 levels are compared', async () => {
    const [buyer, seller, near, far, shopId] = [U(101), U(102), U(103), U(104), U(110)];
    await ds.query('DELETE FROM wash_trading_flags');
    await ds.query('DELETE FROM mlm_closure');
    await ds.query('DELETE FROM payout_requests');
    await ds.query('DELETE FROM shops');
    await ds.getRepository('Shop').insert({
      id: shopId, ownerId: seller, name: 'S2', taxId: 'T', countryCode: 'TW',
      documentUrl: 'https://x/d.webp', status: 'APPROVED',
    } as never);
    await ds.query(`INSERT INTO mlm_closure (ancestor_id, descendant_id, depth) VALUES ($1,$2,25)`, [far, seller]);
    const repo = ds.getRepository('PayoutRequest');
    for (const userId of [buyer, far]) {
      await repo.insert({
        userId, amount: '1.00', currency: 'PTS', status: 'PENDING', createdByPinVerified: true,
        bankInfo: { bankName: 'B', accountNumber: '5555 6666 77', accountName: 'N' },
      } as never);
    }
    const svc = new WashTradingFlagService(ds, { warn: jest.fn(), error: jest.fn() } as never);
    expect(await svc.check({ orderId: U(120), buyerId: buyer, shopId, subtotal: '1.00' })).toEqual([]);
    await ds.query(`UPDATE mlm_closure SET depth = 3`);
    const flags = await svc.check({ orderId: U(121), buyerId: buyer, shopId, subtotal: '1.00' });
    expect(flags.map((f) => f.rule)).toEqual(['SHARED_BANK_ACCOUNT']);
    void near;
  });
});
