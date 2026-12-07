import { ReviewStatus } from '../../common/constants/review-status';
import { UserRole } from '../../common/constants/user-role';
import { UserStatus } from '../../common/constants/user-status';
import { Product } from '../products/entities/product.entity';
import { ProductReviewReply } from '../reviews/entities/product-review-reply.entity';
import { ProductReview } from '../reviews/entities/product-review.entity';
import { DsarRequest, DsarRequestStatus } from './entities/dsar-request.entity';
import { User } from './entities/user.entity';
import { DsarService } from './dsar.service';

/**
 * P6 must not block a data-subject deletion: the hidden-review rule only
 * stops the author's self-service delete (ReviewsService.remove). DSAR
 * execution soft-deletes every review of the user, hidden ones included.
 */
describe('DsarService.execute vs moderator-hidden reviews (P6)', () => {
  it('deletes VISIBLE and HIDDEN reviews of the erased user', async () => {
    const request = { id: 'd1', status: DsarRequestStatus.APPROVED, targetUserId: 'u1' };
    const user = {
      id: 'u1', fullName: 'X', email: 'x@y.z', avatarUrl: null,
      status: UserStatus.ACTIVE, roles: [UserRole.BUYER],
    };
    const reviews = [
      { id: 'r1', productId: 'p1', status: ReviewStatus.VISIBLE },
      { id: 'r2', productId: 'p2', status: ReviewStatus.HIDDEN },
      { id: 'r3', productId: 'p3', status: ReviewStatus.DELETED },
    ];
    const saved: Array<{ id: string; status: ReviewStatus }> = [];
    const qb = (row: unknown) => {
      const q: Record<string, unknown> = {};
      for (const k of ['setLock', 'where']) q[k] = () => q;
      q.getOne = async () => row;
      return q;
    };
    const reviewQb: Record<string, unknown> = {};
    for (const k of ['select', 'addSelect', 'where', 'andWhere']) reviewQb[k] = () => reviewQb;
    reviewQb.getRawOne = async () => ({ avg: '0', count: '0' });
    const repos = new Map<unknown, unknown>([
      [DsarRequest, { createQueryBuilder: () => qb(request), save: async (r: unknown) => r }],
      [User, { createQueryBuilder: () => qb(user), save: async (u: unknown) => u }],
      [
        ProductReview,
        {
          find: async () => reviews,
          save: async (r: { id: string; status: ReviewStatus }) => (saved.push({ ...r }), r),
          createQueryBuilder: () => reviewQb,
        },
      ],
      [ProductReviewReply, { delete: async () => undefined }],
      [Product, { update: async () => undefined }],
    ]);
    const manager = { getRepository: (e: unknown) => repos.get(e), query: async () => [{ n: 0, available: '0', frozen: '0' }] };
    const dataSource = { transaction: async (fn: (m: unknown) => unknown) => fn(manager) };
    const svc = new DsarService(
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      dataSource as never,
      { revokeAllUserRefreshTokens: jest.fn() } as never,
      {} as never,
      { info: jest.fn() } as never,
    );
    await svc.execute('admin', 'd1');
    expect(saved.map((s) => [s.id, s.status])).toEqual([
      ['r1', ReviewStatus.DELETED],
      ['r2', ReviewStatus.DELETED],
    ]);
    expect(user.status).toBe(UserStatus.DELETED);
  });
});
