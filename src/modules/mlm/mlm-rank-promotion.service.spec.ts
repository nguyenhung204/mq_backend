import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { MlmRankPromotionService } from './mlm-rank-promotion.service';

describe('MlmRankPromotionService', () => {
  const usersRepo = {
    count: jest.fn(),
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
  const ruleRepo = {
    ensureSeeded: jest.fn().mockResolvedValue(undefined),
    findByFromRank: jest.fn(),
    listActive: jest.fn().mockResolvedValue([]),
    listAll: jest.fn().mockResolvedValue([]),
  };
  const rankConfig = {
    list: jest.fn().mockResolvedValue([]),
  };

  let service: MlmRankPromotionService;

  beforeEach(() => {
    jest.clearAllMocks();
    // Default mock: return rules matching the legacy hardcoded ones
    ruleRepo.findByFromRank.mockImplementation(async (fromRank: number) => {
      const rules: Record<number, { fromRank: number; toRank: number; mode: string; requiredF1Rank: number | null; count: number; isActive: boolean }> = {
        0: { fromRank: 0, toRank: 1, mode: 'qualify_orders', requiredF1Rank: null, count: 2, isActive: true },
        1: { fromRank: 1, toRank: 2, mode: 'f1_rank', requiredF1Rank: 1, count: 2, isActive: true },
        2: { fromRank: 2, toRank: 3, mode: 'f1_rank', requiredF1Rank: 2, count: 2, isActive: true },
        3: { fromRank: 3, toRank: 4, mode: 'f1_rank', requiredF1Rank: 3, count: 2, isActive: true },
        4: { fromRank: 4, toRank: 5, mode: 'f1_rank', requiredF1Rank: 4, count: 2, isActive: true },
        5: { fromRank: 5, toRank: 6, mode: 'f1_rank', requiredF1Rank: 5, count: 2, isActive: true },
        6: { fromRank: 6, toRank: 7, mode: 'f1_rank', requiredF1Rank: 6, count: 2, isActive: true },
        7: { fromRank: 7, toRank: 8, mode: 'f1_rank', requiredF1Rank: 7, count: 3, isActive: true },
        8: { fromRank: 8, toRank: 9, mode: 'f1_rank', requiredF1Rank: 8, count: 3, isActive: true },
        9: { fromRank: 9, toRank: 10, mode: 'f1_rank', requiredF1Rank: 9, count: 2, isActive: true },
      };
      return rules[fromRank] ?? null;
    });
    service = new MlmRankPromotionService(
      usersRepo as never,
      orders as never,
      users as never,
      notify as never,
      audit as never,
      ruleRepo as never,
      rankConfig as never,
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

  describe('onRankChanged cascade', () => {
    it('walks upline while promotions succeed and stops when F2-only would not help', async () => {
      // B changed rank → check A → promote A → check root (no referrer)
      users.findById
        .mockResolvedValueOnce(
          seller({ id: 'B', mlmRank: 1, referrerId: 'A' }),
        )
        .mockResolvedValueOnce(seller({ id: 'A', mlmRank: 1, referrerId: null }));

      const tryPromote = jest
        .spyOn(service, 'tryPromote')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false);

      await service.onRankChanged('B');

      expect(tryPromote).toHaveBeenCalledWith('A');
      expect(tryPromote).toHaveBeenCalledTimes(1);
    });

    it('cascades A then root when both qualify', async () => {
      users.findById
        .mockResolvedValueOnce(
          seller({ id: 'C', mlmRank: 1, referrerId: 'B' }),
        )
        .mockResolvedValueOnce(
          seller({ id: 'B', mlmRank: 2, referrerId: 'A' }),
        )
        .mockResolvedValueOnce(
          seller({ id: 'A', mlmRank: 3, referrerId: null }),
        );

      const tryPromote = jest
        .spyOn(service, 'tryPromote')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(true);

      await service.onRankChanged('C');

      expect(tryPromote.mock.calls.map((c) => c[0])).toEqual(['B', 'A']);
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
