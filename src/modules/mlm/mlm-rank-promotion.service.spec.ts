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
