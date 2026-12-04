import { MlmCommissionsController } from './mlm-commissions.controller';

describe('MlmCommissionsController.list (M2 points field)', () => {
  const rows = [
    { id: 'a', payoutAmount: '180.00', meta: { points: 5.58, currency: 'PTS' } },
    { id: 'b', payoutAmount: '10.00', meta: null },
    { id: 'c', payoutAmount: '0.50', meta: { points: 0 } },
    { id: 'd', payoutAmount: '1.00', meta: { points: '7' } },
  ];
  const commissions = {
    listForUser: jest.fn().mockResolvedValue({ items: rows, total: 4, page: 1, pageSize: 20 }),
  };
  const users = { findByIdOrFail: jest.fn().mockResolvedValue({ fullName: 'N', email: 'n@x.io' }) };
  const controller = new MlmCommissionsController(commissions as never, users as never, { get: async () => false } as never);

  it('exposes credited points next to the TWD payoutAmount', async () => {
    const res = await controller.list({ id: 'u1' } as never, { page: 1, pageSize: 20 } as never);
    expect(res.data.items.map((i: { id: string; points: number | null }) => [i.id, i.points])).toEqual([
      ['a', 5.58],
      ['b', null],
      ['c', 0],
      ['d', null],
    ]);
    expect(res.data.items[0].payoutAmount).toBe('180.00');
  });
});
