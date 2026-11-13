import { ReferralCommissionReversalListener } from './referral-commission-reversal.listener';

describe('ReferralCommissionReversalListener audit', () => {
  const run = async (result: unknown) => {
    const audit = { info: jest.fn(), error: jest.fn() };
    const l = new ReferralCommissionReversalListener(
      { reverseBySourceOrderIdempotent: jest.fn(async () => result) } as never,
      audit as never,
    );
    await l.handle({ orderId: 'o1' } as never);
    return audit;
  };

  it('reversed row: success with the ledger id', async () => {
    const a = await run({ id: 'led-1' });
    expect(a.info).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: 'success', meta: { reversedLedgerId: 'led-1' } }),
    );
  });

  it('shortfall / nothing reversed: never a success with a null ledger id', async () => {
    const a = await run(null);
    expect(a.info).toHaveBeenCalledTimes(1);
    const call = a.info.mock.calls[0][0];
    expect(call.outcome).not.toBe('success');
    expect(call.meta).toBeUndefined();
  });
});
