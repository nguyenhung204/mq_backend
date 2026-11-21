import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { MlmClosure } from './entities/mlm-closure.entity';
import { MLM_TREE_LOCK_KEY, MlmClosureService } from './mlm-closure.service';

/**
 * When a user is soft-deleted:
 * 1. Detach them from the MLM closure table (reparent to root, preserve downline subtree).
 * 2. Clear referrer_id on all direct downline so commission lookups never
 *    resolve a DELETED referrer.
 * Both run in one transaction under the exclusive tree lock (C4).
 */
@Injectable()
export class MlmUserDeletedListener {
  constructor(
    private readonly closureService: MlmClosureService,
    @InjectRepository(User)
    private readonly users: Repository<User>,
    @InjectPinoLogger(MlmUserDeletedListener.name)
    private readonly logger: PinoLogger,
  ) {}

  @OnEvent('user.deleted')
  async handle(payload: { userId: string }): Promise<void> {
    // C4: both steps in ONE transaction under the exclusive tree lock (the same lock the admin reparent takes and the
    // sub-account creation takes shared): a sub-account created below the deleted user at this moment can no longer
    // copy ancestors that this detach is removing, and closure / referrer_id never disagree half way.
    try {
      const affected = await this.users.manager.transaction(async (m) => {
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [MLM_TREE_LOCK_KEY]);
        const self = await m.getRepository(MlmClosure).count({
          where: { ancestorId: payload.userId, descendantId: payload.userId, depth: 0 },
        });
        if (self > 0) await this.closureService.reparent(payload.userId, null, m);
        const result = await m
          .createQueryBuilder()
          .update(User)
          .set({ referrerId: null })
          .where('referrer_id = :userId', { userId: payload.userId })
          .execute();
        return result.affected ?? 0;
      });
      this.logger.info(
        { userId: payload.userId, affected },
        '[MlmUserDeletedListener] Detached deleted user from the MLM tree and cleared referrer_id on its direct downline',
      );
    } catch (err) {
      this.logger.error(
        { err, userId: payload.userId },
        '[MlmUserDeletedListener] Failed to detach deleted user from the MLM tree',
      );
    }
  }
}
