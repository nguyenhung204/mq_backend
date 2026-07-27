import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';

describe('MlmRankPromotionService', () => {
  const usersRepo = {
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
    find: jest.fn(),
  };
  const orders = {
    createQueryBuilder: jest.fn(),
  };
  const users = {
    findById: jest.fn(),
    findByIdOrFail: jest.fn(),
    updateMlmRank: jest.fn(),
  };
  const notify = { toUser: jest.fn().mockResolvedValue(undefined) };
  const audit = { info: jest.fn(), error: jest.fn() };

  let service: MlmRankPromotionService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new MlmRankPromotionService(
      usersRepo as never,
      orders as never,
      users as never,
      notify as never,
      audit as never,
    );
  });

  function seller(partial: {
    id: string;
    mlmRank: number;
    referrerId?: string | null;
    roles?: UserRole[];
  }) {
    return {
      status: UserStatus.ACTIVE,
      roles: partial.roles ?? [UserRole.SELLER],
      referrerId: partial.referrerId ?? null,
      ...partial,
    };
  }

  describe('tryPromote', () => {
    it('promotes Seller→NPP when 2 F1 have qualify orders', async () => {
      users.findById.mockResolvedValue(
        seller({ id: 'A', mlmRank: 0, roles: [UserRole.SELLER] }),
      );
      jest.spyOn(service, 'countF1WithQualifyOrder').mockResolvedValue(2);
      users.updateMlmRank.mockResolvedValue(seller({ id: 'A', mlmRank: 1 }));

      await expect(service.tryPromote('A')).resolves.toBe(true);
      expect(users.updateMlmRank).toHaveBeenCalledWith('A', 1);
      expect(audit.info).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'mlm.rank.auto_promote' }),
      );
    });

    it('does not promote Seller→NPP when only 1 F1 qualifies', async () => {
      users.findById.mockResolvedValue(seller({ id: 'A', mlmRank: 0 }));
      jest.spyOn(service, 'countF1WithQualifyOrder').mockResolvedValue(1);

      await expect(service.tryPromote('A')).resolves.toBe(false);
      expect(users.updateMlmRank).not.toHaveBeenCalled();
    });

    it('skips Seller→NPP when user is not SELLER', async () => {
      users.findById.mockResolvedValue(
        seller({ id: 'A', mlmRank: 0, roles: [UserRole.BUYER] }),
      );

      await expect(service.tryPromote('A')).resolves.toBe(false);
      expect(users.updateMlmRank).not.toHaveBeenCalled();
    });

    it('promotes NPP→NPP KV when 2 F1 have rank >= 1', async () => {
      users.findById.mockResolvedValue(seller({ id: 'A', mlmRank: 1 }));
      jest.spyOn(service, 'countF1WithRank').mockResolvedValue(2);
      users.updateMlmRank.mockResolvedValue(seller({ id: 'A', mlmRank: 2 }));

      await expect(service.tryPromote('A')).resolves.toBe(true);
      expect(service.countF1WithRank).toHaveBeenCalledWith('A', 1);
      expect(users.updateMlmRank).toHaveBeenCalledWith('A', 2);
    });

    it('requires 3 F1 at HQ for HQ 1★', async () => {
      users.findById.mockResolvedValue(seller({ id: 'A', mlmRank: 7 }));
      jest.spyOn(service, 'countF1WithRank').mockResolvedValue(2);

      await expect(service.tryPromote('A')).resolves.toBe(false);

      jest.spyOn(service, 'countF1WithRank').mockResolvedValue(3);
      users.updateMlmRank.mockResolvedValue(seller({ id: 'A', mlmRank: 8 }));
      await expect(service.tryPromote('A')).resolves.toBe(true);
      expect(users.updateMlmRank).toHaveBeenCalledWith('A', 8);
    });
  });

  describe('promoteWhileEligible / onRankChanged', () => {
    it('multi-steps the same sponsor before climbing upline', async () => {
      users.findById.mockResolvedValue(
        seller({ id: 'B', mlmRank: 1, referrerId: 'A' }),
      );

      const promoteWhile = jest
        .spyOn(service, 'promoteWhileEligible')
        .mockResolvedValue({
          userId: 'A',
          fromRank: 5,
          toRank: 7,
          promoted: true,
        });

      // After promote, climb — A has no referrer
      users.findById
        .mockResolvedValueOnce(
          seller({ id: 'B', mlmRank: 1, referrerId: 'A' }),
        )
        .mockResolvedValueOnce(
          seller({ id: 'A', mlmRank: 7, referrerId: null }),
        );

      await service.onRankChanged('B');

      expect(promoteWhile).toHaveBeenCalledWith('A');
      expect(promoteWhile).toHaveBeenCalledTimes(1);
    });

    it('cascades B then A when both promote', async () => {
      users.findById
        .mockResolvedValueOnce(
          seller({ id: 'C', mlmRank: 1, referrerId: 'B' }),
        )
        .mockResolvedValueOnce(
          seller({ id: 'B', mlmRank: 3, referrerId: 'A' }),
        )
        .mockResolvedValueOnce(
          seller({ id: 'A', mlmRank: 4, referrerId: null }),
        );

      const promoteWhile = jest
        .spyOn(service, 'promoteWhileEligible')
        .mockResolvedValueOnce({
          userId: 'B',
          fromRank: 2,
          toRank: 3,
          promoted: true,
        })
        .mockResolvedValueOnce({
          userId: 'A',
          fromRank: 3,
          toRank: 4,
          promoted: true,
        });

      await service.onRankChanged('C');

      expect(promoteWhile.mock.calls.map((c) => c[0])).toEqual(['B', 'A']);
    });

    it('stops climbing when sponsor does not promote', async () => {
      users.findById.mockResolvedValue(
        seller({ id: 'B', mlmRank: 1, referrerId: 'A' }),
      );
      jest.spyOn(service, 'promoteWhileEligible').mockResolvedValue({
        userId: 'A',
        fromRank: 1,
        toRank: 1,
        promoted: false,
      });

      await service.onRankChanged('B');
      expect(service.promoteWhileEligible).toHaveBeenCalledTimes(1);
    });
  });

  describe('reconcileUser', () => {
    it('promotes self then cascades upline', async () => {
      const self = jest.spyOn(service, 'promoteWhileEligible').mockResolvedValue({
        userId: 'A',
        fromRank: 5,
        toRank: 7,
        promoted: true,
      });
      const cascade = jest
        .spyOn(service, 'onRankChanged')
        .mockResolvedValue(undefined);

      const result = await service.reconcileUser('A');

      expect(self).toHaveBeenCalledWith('A');
      expect(cascade).toHaveBeenCalledWith('A');
      expect(result).toEqual({
        userId: 'A',
        fromRank: 5,
        toRank: 7,
        promoted: true,
      });
    });
  });

  describe('reconcileBatch', () => {
    it('respects limit and only returns promoted users', async () => {
      usersRepo.createQueryBuilder.mockReturnValue({
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([
          seller({ id: 's1', mlmRank: 5 }),
          seller({ id: 's2', mlmRank: 4 }),
        ]),
      });
      usersRepo.find.mockResolvedValue([]);

      jest
        .spyOn(service, 'reconcileUser')
        .mockResolvedValueOnce({
          userId: 's1',
          fromRank: 5,
          toRank: 7,
          promoted: true,
        })
        .mockResolvedValueOnce({
          userId: 's2',
          fromRank: 4,
          toRank: 4,
          promoted: false,
        });

      const result = await service.reconcileBatch({ limit: 2 });
      expect(result.checked).toBe(2);
      expect(result.promotedUsers).toEqual([
        { userId: 's1', fromRank: 5, toRank: 7, promoted: true },
      ]);
    });
  });

  describe('countF1WithRank', () => {
    it('counts only direct F1 with required rank (repo filter)', async () => {
      usersRepo.count.mockResolvedValue(2);
      await expect(service.countF1WithRank('A', 1)).resolves.toBe(2);
      expect(usersRepo.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          referrerId: 'A',
          status: UserStatus.ACTIVE,
        }),
      });
    });
  });
});
