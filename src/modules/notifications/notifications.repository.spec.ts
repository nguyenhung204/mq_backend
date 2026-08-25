import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NotificationsRepository } from './notifications.repository';

describe('NotificationsRepository inbox SQL', () => {
  const src = readFileSync(
    join(__dirname, 'notifications.repository.ts'),
    'utf8',
  );

  it('does not bind uuid userId against varchar target_value', () => {
    expect(src).toContain('CAST(:targetUserId AS varchar)');
    expect(src).not.toMatch(/t\.target_value = :userId\b/);
  });
});

describe('NotificationsRepository.listAdminSent', () => {
  it('paginates notifications then attaches targets without a join', async () => {
    const orm = {
      findAndCount: jest.fn().mockResolvedValue([
        [{ id: 'n1', createdBy: 'admin-1' }],
        1,
      ]),
    };
    const targets = {
      find: jest.fn().mockResolvedValue([
        {
          notificationId: 'n1',
          targetType: 'ALL',
          targetValue: null,
          shopId: null,
        },
      ]),
    };
    const repo = new NotificationsRepository(
      orm as never,
      targets as never,
      {} as never,
    );

    const result = await repo.listAdminSent({ page: 1, pageSize: 20 });

    expect(orm.findAndCount).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 0,
        take: 20,
        order: { createdAt: 'DESC' },
      }),
    );
    expect(targets.find).toHaveBeenCalled();
    expect(result.total).toBe(1);
    expect(result.items[0].targets).toEqual([
      expect.objectContaining({ notificationId: 'n1', targetType: 'ALL' }),
    ]);
  });
});
