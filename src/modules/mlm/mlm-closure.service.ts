import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { MlmClosure } from './entities/mlm-closure.entity';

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
  ): Promise<boolean> {
    if (ancestorId === descendantId) return true;
    const count = await this.closure.count({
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
}
