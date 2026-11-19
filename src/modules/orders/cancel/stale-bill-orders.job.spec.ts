import { NotificationType } from '../../../common/constants/notification-type';
import { StaleBillOrdersJob } from './stale-bill-orders.job';

const NOW = new Date('2026-11-15T01:00:00Z'); // 09:00 Taipei on 2026-11-15
const DAY = 24 * 3600_000;

type O = {
  id: string; code: string; shopId: string;
  paymentFirstProofAt: Date; paymentEscalatedAt: Date | null;
};
const order = (id: string, hoursAgo: number, over: Partial<O> = {}): O => ({
  id, code: `C-${id}`, shopId: 'shop-1',
  paymentFirstProofAt: new Date(NOW.getTime() - hoursAgo * 3600_000),
  paymentEscalatedAt: null,
  ...over,
});

describe('StaleBillOrdersJob (R5)', () => {
  const orderRepo = { findStaleBillCandidates: jest.fn(), claimStaleBillReminder: jest.fn(), releaseStaleBillReminder: jest.fn() };
  const cancelService = { cancelStaleBill: jest.fn() };
  const payment = { escalateStaleProof: jest.fn() };
  const notify = { toShopOwner: jest.fn() };
  const settings = { get: jest.fn() };
  const shops = { findById: jest.fn() };
  const users = { findById: jest.fn() };
  const mail = { send: jest.fn() };
  const config = { get: jest.fn() };
  const logger = { info: jest.fn(), error: jest.fn(), warn: jest.fn() };
  const job = new StaleBillOrdersJob(
    orderRepo as never, cancelService as never, payment as never,
    notify as never, settings as never, shops as never, users as never, mail as never,
    config as never, logger as never,
  );

  /** the candidate query honours firstProofBefore / afterId / limit like the SQL does */
  let rows: O[];
  let claimedDays: Map<string, string>;

  beforeEach(() => {
    for (const g of [orderRepo, cancelService, payment, notify, settings, shops, users, mail, config, logger]) {
      for (const fn of Object.values(g)) (fn as jest.Mock).mockReset();
    }
    rows = [];
    claimedDays = new Map();
    settings.get.mockResolvedValue(null);
    orderRepo.findStaleBillCandidates.mockImplementation(
      async (o: { firstProofBefore: Date; afterId?: string | null; limit?: number }) =>
        rows
          .filter((r) => r.paymentFirstProofAt.getTime() <= o.firstProofBefore.getTime())
          .filter((r) => !o.afterId || r.id > o.afterId)
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .slice(0, o.limit ?? 100),
    );
    orderRepo.claimStaleBillReminder.mockImplementation(async (id: string, today: string) => {
      const prev = claimedDays.get(id);
      if (prev && prev >= today) return false;
      claimedDays.set(id, today);
      return true;
    });
    orderRepo.releaseStaleBillReminder.mockImplementation(async (id: string, today: string) => {
      if (claimedDays.get(id) === today) claimedDays.delete(id);
    });
    cancelService.cancelStaleBill.mockResolvedValue(true);
    payment.escalateStaleProof.mockImplementation(async (o: O) => ({ ...o, paymentEscalatedAt: NOW }));
    notify.toShopOwner.mockResolvedValue(undefined);
    shops.findById.mockResolvedValue({ id: 'shop-1', ownerId: 'owner-1' });
    users.findById.mockResolvedValue({ id: 'owner-1', email: 'seller@example.com' });
    mail.send.mockResolvedValue(undefined);
    config.get.mockReturnValue('https://shop.example/');
  });

  describe('reminders (default: auto-cancel disabled)', () => {
    it('reminds the seller once for a bill that waited more than a day; younger bills are left alone', async () => {
      rows = [order('a', 30), order('b', 23)];
      const res = await job.run(NOW);
      expect(res).toMatchObject({ cancelled: 0, reminded: 1 });
      expect(cancelService.cancelStaleBill).not.toHaveBeenCalled();
      expect(notify.toShopOwner).toHaveBeenCalledTimes(1);
      expect(notify.toShopOwner).toHaveBeenCalledWith(
        'shop-1',
        expect.any(String),
        expect.stringContaining('C-a'),
        NotificationType.ORDER_STALE_BILL_REMINDER,
        { orderId: 'a', shopId: 'shop-1', orderCode: 'C-a' },
      );
      const body = notify.toShopOwner.mock.calls[0][2] as string;
      expect(body).toContain('1 day(s)');
      expect(body).not.toContain('cancelled automatically');
    });

    describe('C1-7 email reminder', () => {
      it('emails the shop owner next to the in-app reminder: order code and link only', async () => {
        rows = [order('a', 30)];
        await job.run(NOW);
        expect(mail.send).toHaveBeenCalledTimes(1);
        expect(mail.send).toHaveBeenCalledWith({
          template: 'ORDER_STALE_BILL_REMINDER',
          to: 'seller@example.com',
          variables: { orderCode: 'C-a', link: 'https://shop.example/seller/orders' },
        });
      });

      it('one email per order per day (same claim): same-day reruns and racing instances send once, the next day again', async () => {
        rows = [order('a', 30)];
        await Promise.all([job.run(NOW), job.run(NOW)]);
        await job.run(new Date(NOW.getTime() + 3600_000));
        expect(mail.send).toHaveBeenCalledTimes(1);
        await job.run(new Date('2026-11-15T16:00:00Z'));
        expect(mail.send).toHaveBeenCalledTimes(2);
      });

      it('no address (or no owner / shop): no email, the in-app reminder still counts', async () => {
        rows = [order('a', 30)];
        users.findById.mockResolvedValue({ id: 'owner-1', email: null });
        expect((await job.run(NOW)).reminded).toBe(1);
        shops.findById.mockResolvedValue(null);
        rows = [order('b', 30)];
        expect((await job.run(NOW)).reminded).toBe(1);
        expect(mail.send).not.toHaveBeenCalled();
        expect(notify.toShopOwner).toHaveBeenCalledTimes(2);
      });

      it('a mail failure never blocks the job nor hands the claim back (no duplicate in-app reminder on retry)', async () => {
        rows = [order('a', 30), order('b', 30)];
        mail.send.mockRejectedValue(new Error('smtp down'));
        const res = await job.run(NOW);
        expect(res.reminded).toBe(2);
        expect(orderRepo.releaseStaleBillReminder).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalled();
        await job.run(NOW);
        expect(notify.toShopOwner).toHaveBeenCalledTimes(2);
      });

      it('a lookup failure (shop/user read) is also swallowed', async () => {
        rows = [order('a', 30)];
        users.findById.mockRejectedValue(new Error('db'));
        expect((await job.run(NOW)).reminded).toBe(1);
      });

      it('no email for an order that is auto-cancelled or still younger than a day', async () => {
        rows = [order('young', 5)];
        await job.run(NOW);
        expect(mail.send).not.toHaveBeenCalled();
      });
    });

    it('is idempotent per day and order: a second run the same Taipei day sends nothing, the next day sends again', async () => {
      rows = [order('a', 30)];
      await job.run(NOW);
      await job.run(new Date(NOW.getTime() + 3600_000)); // 10:00 same day
      expect(notify.toShopOwner).toHaveBeenCalledTimes(1);
      await job.run(new Date('2026-11-15T16:00:00Z')); // 00:00 Taipei next day
      expect(notify.toShopOwner).toHaveBeenCalledTimes(2);
    });

    it('two instances racing: only the one that wins the claim sends', async () => {
      rows = [order('a', 30)];
      const [r1, r2] = await Promise.all([job.run(NOW), job.run(NOW)]);
      expect(r1.reminded + r2.reminded).toBe(1);
      expect(notify.toShopOwner).toHaveBeenCalledTimes(1);
    });

    it('sets the needs-handling marker (existing escalation) only for bills older than 48h and not yet flagged', async () => {
      rows = [order('young', 30), order('old', 49), order('flagged', 80, { paymentEscalatedAt: new Date('2026-11-13T00:00:00Z') })];
      const res = await job.run(NOW);
      expect(payment.escalateStaleProof.mock.calls.map((c) => (c[0] as O).id)).toEqual(['old']);
      expect(res.escalated).toBe(1);
      expect(res.reminded).toBe(3); // flagged orders are still reminded daily
    });

    it('exactly 48h counts as overdue for the marker; 24h exactly counts as waited a day', async () => {
      rows = [order('x', 48), order('y', 24)];
      await job.run(NOW);
      expect(payment.escalateStaleProof.mock.calls.map((c) => (c[0] as O).id)).toEqual(['x']);
      expect(notify.toShopOwner).toHaveBeenCalledTimes(2);
    });

    it('one failing order does not stop the others', async () => {
      rows = [order('a', 30), order('b', 30)];
      notify.toShopOwner.mockRejectedValueOnce(new Error('boom'));
      const res = await job.run(NOW);
      expect(notify.toShopOwner).toHaveBeenCalledTimes(2);
      expect(res.reminded).toBe(1);
      expect(logger.error).toHaveBeenCalledTimes(1);
    });

    it('the needs-handling marker follows the bill clock: a bill re-uploaded after a (staff) rejection is not flagged until 48 h after the re-upload', async () => {
      const reup = (hours: number) => new Date(NOW.getTime() - hours * 3600_000);
      rows = [
        order('fresh', 100, { paymentReuploadedAt: reup(30) } as never), // first proof 100 h ago, re-upload 30 h ago
        order('due', 100, { paymentReuploadedAt: reup(49) } as never),
      ];
      const res = await job.run(NOW);
      expect(payment.escalateStaleProof.mock.calls.map((c) => (c[0] as O).id)).toEqual(['due']);
      expect(res.escalated).toBe(1);
    });

    it('a claim that replaces an OLDER day is handed back as that older day, not as null', async () => {
      rows = [order('a', 30, { staleBillRemindedOn: '2026-11-13' } as never)];
      claimedDays.set('a', '2026-11-13');
      notify.toShopOwner.mockRejectedValueOnce(new Error('boom'));
      await job.run(NOW);
      expect(orderRepo.releaseStaleBillReminder).toHaveBeenCalledWith('a', '2026-11-15', '2026-11-13');
    });

    it('a failed send hands the per-day claim back, so the next run the same day retries it (and a success keeps it)', async () => {
      rows = [order('a', 30)];
      notify.toShopOwner.mockRejectedValueOnce(new Error('boom'));
      const first = await job.run(NOW);
      expect(first.reminded).toBe(0);
      expect(orderRepo.releaseStaleBillReminder).toHaveBeenCalledWith('a', '2026-11-15', null);
      const second = await job.run(new Date(NOW.getTime() + 3600_000));
      expect(second.reminded).toBe(1);
      await job.run(new Date(NOW.getTime() + 7200_000));
      expect(notify.toShopOwner).toHaveBeenCalledTimes(2); // claim kept after the success
      expect(orderRepo.releaseStaleBillReminder).toHaveBeenCalledTimes(1);
    });

    it('the waited days of a re-uploaded bill count from the latest upload after a rejection', async () => {
      rows = [
        order('r', 30, {
          paymentFirstProofAt: new Date(NOW.getTime() - 10 * 24 * 3600_000),
          paymentProofUploadedAt: new Date(NOW.getTime() - 30 * 3600_000),
          paymentRejectCount: 1,
        } as never),
      ];
      await job.run(NOW);
      expect(notify.toShopOwner.mock.calls[0][2] as string).toContain('1 day(s)');
    });

    it('pages through more orders than one page without repeating or skipping any', async () => {
      rows = Array.from({ length: 230 }, (_v, i) => order(`o${String(i).padStart(4, '0')}`, 30));
      const res = await job.run(NOW);
      expect(res.reminded).toBe(230);
      expect(new Set(notify.toShopOwner.mock.calls.map((c) => (c[4] as { orderId: string }).orderId)).size).toBe(230);
    });
  });

  describe('auto-cancel (setting proofStaleAutoCancelDays)', () => {
    it('null (default) never cancels, however old', async () => {
      rows = [order('a', 24 * 400)];
      await job.run(NOW);
      expect(cancelService.cancelStaleBill).not.toHaveBeenCalled();
    });

    it('N days: cancels bills whose first proof is >= N days old with the cut passed to the locked re-check', async () => {
      settings.get.mockResolvedValue(3);
      rows = [order('old', 24 * 3), order('young', 24 * 3 - 1)];
      const res = await job.run(NOW);
      expect(cancelService.cancelStaleBill).toHaveBeenCalledTimes(1);
      expect(cancelService.cancelStaleBill).toHaveBeenCalledWith('old', new Date(NOW.getTime() - 3 * DAY), 3);
      expect(res.cancelled).toBe(1);
    });

    it('reads the setting on the run (a change takes effect the next run)', async () => {
      rows = [order('a', 24 * 5)];
      settings.get.mockResolvedValue(null);
      await job.run(NOW);
      expect(cancelService.cancelStaleBill).not.toHaveBeenCalled();
      settings.get.mockResolvedValue(2);
      await job.run(NOW);
      expect(cancelService.cancelStaleBill).toHaveBeenCalledTimes(1);
    });

    it('cancelled orders are not reminded in the same run (they are no longer candidates)', async () => {
      settings.get.mockResolvedValue(3);
      rows = [order('old', 24 * 4), order('mid', 24 * 2)];
      cancelService.cancelStaleBill.mockImplementation(async (id: string) => {
        rows = rows.filter((r) => r.id !== id);
        return true;
      });
      const res = await job.run(NOW);
      expect(res).toMatchObject({ cancelled: 1, reminded: 1 });
      expect(notify.toShopOwner.mock.calls.map((c) => (c[4] as { orderId: string }).orderId)).toEqual(['mid']);
      expect(notify.toShopOwner.mock.calls[0][2]).toContain('cancelled automatically 3 days');
    });

    it('a refused cancel (order changed under lock) is not counted and a throwing one does not stop the run', async () => {
      settings.get.mockResolvedValue(1);
      rows = [order('a', 48), order('b', 48), order('c', 48)];
      cancelService.cancelStaleBill
        .mockResolvedValueOnce(false)
        .mockRejectedValueOnce(new Error('db'))
        .mockResolvedValueOnce(true);
      const res = await job.run(NOW);
      expect(res.cancelled).toBe(1);
      expect(cancelService.cancelStaleBill).toHaveBeenCalledTimes(3);
    });
  });
});
