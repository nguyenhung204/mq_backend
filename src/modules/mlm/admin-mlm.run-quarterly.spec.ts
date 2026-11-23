import { AdminMlmController } from './admin-mlm.controller';

describe('POST /admin/mlm/commissions/run-quarterly passes the explicit late-snapshot flag', () => {
  const runForQuarter = jest.fn();
  const audit = { info: jest.fn() };
  const actor = { id: 'admin-1', email: 'acc@mq.test' };
  let controller: AdminMlmController;

  beforeEach(() => {
    // shared mocks are reset every test (jest --randomize)
    runForQuarter.mockReset().mockResolvedValue({ periodKey: '2026Q3', status: 'COMPLETED' });
    audit.info.mockReset();
    const stub = {} as never;
    controller = new AdminMlmController(
      stub, stub, stub, stub, { runForQuarter } as never, stub, stub, stub, stub, stub, audit as never,
    );
  });

  it('defaults to false and passes the acting admin', async () => {
    await controller.runQuarterly(actor as never, { periodKey: '2026Q3' });
    expect(runForQuarter).toHaveBeenCalledWith('2026Q3', { acceptCurrentRanks: false, actor });
  });

  it('passes acceptCurrentRanks=true only when the body says exactly true', async () => {
    await controller.runQuarterly(actor as never, { periodKey: '2026Q3', acceptCurrentRanks: true });
    expect(runForQuarter).toHaveBeenCalledWith('2026Q3', { acceptCurrentRanks: true, actor });
  });

  it('the admin audit records whether the flag was used', async () => {
    await controller.runQuarterly(actor as never, { periodKey: '2026Q3', acceptCurrentRanks: true });
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin.mlm.commissions.run_quarterly',
        meta: expect.objectContaining({ acceptCurrentRanks: true }),
      }),
    );
    audit.info.mockClear();
    await controller.runQuarterly(actor as never, { periodKey: '2026Q3' });
    expect(audit.info).toHaveBeenCalledWith(
      expect.objectContaining({ meta: expect.objectContaining({ acceptCurrentRanks: false }) }),
    );
  });
});
