import { AuditLogRepository } from './audit-log.repository';

describe('AuditLogRepository.insert (SEC-P2-01)', () => {
  it('truncates a 200-char actor IP to 64 so the row is not lost', async () => {
    const created: Record<string, unknown>[] = [];
    const orm = {
      create: jest.fn((r: Record<string, unknown>) => {
        created.push(r);
        return r;
      }),
      save: jest.fn(async (r: unknown) => r),
    };
    const repo = new AuditLogRepository(orm as never);
    await repo.insert({
      level: 'info',
      action: 'order.cancel',
      outcome: 'success',
      actorIp: 'x'.repeat(200),
    } as never);
    expect((created[0].actorIp as string).length).toBe(64);
  });
});
