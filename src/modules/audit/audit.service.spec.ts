import { AuditService } from './audit.service';
import { AuditLog } from '../../infra/logging/audit-log.entity';
import { AuditLogRepository } from '../../infra/logging/audit-log.repository';

function entry(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 'a1',
    ts: new Date('2026-01-02T03:04:05.000Z'),
    level: 'info',
    action: 'some.unknown.action',
    outcome: 'success',
    actorId: 'u1',
    actorEmail: 'a@b.c',
    actorIp: '1.2.3.4',
    resourceType: 'order',
    resourceId: 'o1',
    reason: null,
    meta: { k: 1 },
    beforeJson: null,
    afterJson: { s: 'x' },
    ...overrides,
  } as AuditLog;
}

describe('AuditService', () => {
  const makeService = (items: AuditLog[], total = items.length) => {
    const query = jest
      .fn()
      .mockResolvedValue({ items, total, page: 2, pageSize: 10 });
    const service = new AuditService({
      query,
    } as unknown as AuditLogRepository);
    return { service, query };
  };

  it('passes the filter through to the repository', async () => {
    const { service, query } = makeService([]);
    const filter = { page: 2, pageSize: 10 } as never;
    await service.list(filter);
    expect(query).toHaveBeenCalledWith(filter);
  });

  it('maps entries to views: ISO timestamp, nested actor/resource, copy fields', async () => {
    const { service } = makeService([entry()], 25);
    const res = await service.list({} as never);
    expect(res.message).toBe('Audit logs retrieved successfully');
    const item = res.data.items[0];
    expect(item.ts).toBe('2026-01-02T03:04:05.000Z');
    expect(item.actor).toEqual({ id: 'u1', email: 'a@b.c', ip: '1.2.3.4' });
    expect(item.resource).toEqual({ type: 'order', id: 'o1' });
    expect(item.afterJson).toEqual({ s: 'x' });
    expect(typeof item.title).toBe('string');
    expect(typeof item.category).toBe('string');
    expect(typeof item.outcomeLabel).toBe('string');
  });

  it('returns an empty page without throwing', async () => {
    const { service } = makeService([], 0);
    const res = await service.list({} as never);
    expect(res.data.items).toEqual([]);
  });

  it('preserves null actor and resource fields', async () => {
    const { service } = makeService([
      entry({
        actorId: null,
        actorEmail: null,
        actorIp: null,
        resourceType: null,
        resourceId: null,
      }),
    ]);
    const item = (await service.list({} as never)).data.items[0];
    expect(item.actor).toEqual({ id: null, email: null, ip: null });
    expect(item.resource).toEqual({ type: null, id: null });
  });
});
