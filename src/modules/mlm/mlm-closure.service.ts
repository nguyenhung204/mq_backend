import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { MlmClosure } from './entities/mlm-closure.entity';

/**
 * C4: advisory lock key for tree shape changes. A reparent takes it EXCLUSIVE, a sub-account creation takes it SHARED
 * (many creations run together, a reparent waits for them and they wait for it), so a new child can never copy the
 * ancestors of a parent that is being moved at the same moment, and two reparents cannot each pass the cycle check.
 */
export const MLM_TREE_LOCK_KEY = 'mlm_tree';

/** A reparent that would make a user their own ancestor (self or inside the own downline). */
export class ClosureCycleError extends Error {}

@Injectable()
export class MlmClosureService {
  constructor(
    @InjectRepository(MlmClosure)
    private readonly closure: Repository<MlmClosure>,
  ) {}

  /**
   * Insert self row (depth 0) and, if referrer present, all ancestor→newUser rows.
   */
  async syncOnRegister(
    userId: string,
    referrerId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager
      ? manager.getRepository(MlmClosure)
      : this.closure;

    await repo.save(
      repo.create({
        ancestorId: userId,
        descendantId: userId,
        depth: 0,
      }),
    );

    if (!referrerId) return;

    const ancestors = await repo.find({
      where: { descendantId: referrerId },
    });

    if (ancestors.length === 0) {
      // Referrer missing self-row — still link direct parent
      await repo.save(
        repo.create({
          ancestorId: referrerId,
          descendantId: userId,
          depth: 1,
        }),
      );
      return;
    }

    const rows = ancestors.map((a) =>
      repo.create({
        ancestorId: a.ancestorId,
        descendantId: userId,
        depth: a.depth + 1,
      }),
    );
    await repo.save(rows);
  }

  async isDescendantOf(
    ancestorId: string,
    descendantId: string,
    manager?: EntityManager,
  ): Promise<boolean> {
    if (ancestorId === descendantId) return true;
    const repo = manager ? manager.getRepository(MlmClosure) : this.closure;
    const count = await repo.count({
      where: { ancestorId, descendantId },
    });
    return count > 0;
  }

  async hasSelfRow(userId: string): Promise<boolean> {
    const count = await this.closure.count({
      where: { ancestorId: userId, descendantId: userId, depth: 0 },
    });
    return count > 0;
  }

  async listDownline(
    ancestorId: string,
    opts: { maxDepth: number; limit: number },
  ): Promise<MlmClosure[]> {
    return this.closure
      .createQueryBuilder('c')
      .where('c.ancestor_id = :ancestorId', { ancestorId })
      .andWhere('c.depth > 0')
      .andWhere('c.depth <= :maxDepth', { maxDepth: opts.maxDepth })
      .orderBy('c.depth', 'ASC')
      .addOrderBy('c.descendant_id', 'ASC')
      .take(opts.limit)
      .getMany();
  }

  async countDownline(
    ancestorId: string,
    maxDepth: number,
  ): Promise<number> {
    return this.closure
      .createQueryBuilder('c')
      .where('c.ancestor_id = :ancestorId', { ancestorId })
      .andWhere('c.depth > 0')
      .andWhere('c.depth <= :maxDepth', { maxDepth })
      .getCount();
  }

  /**
   * List upline ancestors of a user (ordered deepest ancestor first → direct parent last).
   * Returns closure rows where descendantId = userId and depth > 0.
   */
  async listUpline(
    userId: string,
    opts: { maxDepth?: number; limit?: number } = {},
  ): Promise<MlmClosure[]> {
    const maxDepth = opts.maxDepth ?? 20;
    const limit = opts.limit ?? 100;
    return this.closure
      .createQueryBuilder('c')
      .where('c.descendant_id = :userId', { userId })
      .andWhere('c.depth > 0')
      .andWhere('c.depth <= :maxDepth', { maxDepth })
      .orderBy('c.depth', 'ASC')
      .take(limit)
      .getMany();
  }

  /**
   * Move `userId` (and their entire downline subtree) under `newReferrerId`
   * (or to root when null). Preserves internal subtree edges.
   */
  async reparent(
    userId: string,
    newReferrerId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    const repo = manager
      ? manager.getRepository(MlmClosure)
      : this.closure;

    if (newReferrerId === userId) {
      throw new ClosureCycleError('Cannot set self as referrer');
    }
    if (newReferrerId) {
      const cycle = await repo.count({
        where: { ancestorId: userId, descendantId: newReferrerId },
      });
      if (cycle > 0) {
        throw new ClosureCycleError('Referrer is in user downline (cycle)');
      }
    }

    const subtree = await repo.find({ where: { ancestorId: userId } });
    if (subtree.length === 0) {
      await this.syncOnRegister(userId, newReferrerId, manager);
      return;
    }
    const subtreeIds = subtree.map((r) => r.descendantId);

    await repo
      .createQueryBuilder()
      .delete()
      .where('descendant_id IN (:...ids)', { ids: subtreeIds })
      .andWhere('ancestor_id NOT IN (:...ids)', { ids: subtreeIds })
      .execute();

    if (!newReferrerId) return;

    let parentAncestors = await repo.find({
      where: { descendantId: newReferrerId },
    });
    if (parentAncestors.length === 0) {
      await repo.save(
        repo.create({
          ancestorId: newReferrerId,
          descendantId: newReferrerId,
          depth: 0,
        }),
      );
      parentAncestors = [
        {
          ancestorId: newReferrerId,
          descendantId: newReferrerId,
          depth: 0,
        } as MlmClosure,
      ];
    }

    const rows = subtree.flatMap((node) =>
      parentAncestors.map((a) =>
        repo.create({
          ancestorId: a.ancestorId,
          descendantId: node.descendantId,
          depth: a.depth + 1 + node.depth,
        }),
      ),
    );
    if (rows.length > 0) {
      await repo.save(rows);
    }
  }
}
