import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { MlmClosureService } from './mlm-closure.service';

/**
 * When a user is soft-deleted:
 * 1. Detach them from the MLM closure table (reparent to root, preserve downline subtree).
 * 2. Clear referrer_id on all direct downline so commission lookups never
 *    resolve a DELETED referrer.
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
    await Promise.all([
      this.detachClosure(payload.userId),
      this.clearDownlineReferrerId(payload.userId),
    ]);
  }

  private async detachClosure(userId: string): Promise<void> {
    try {
      const hasSelfRow = await this.closureService.hasSelfRow(userId);
      if (!hasSelfRow) return;

      await this.closureService.reparent(userId, null);

      this.logger.info(
        { userId },
        '[MlmUserDeletedListener] Detached deleted user from MLM closure tree',
      );
    } catch (err) {
      this.logger.error(
        { err, userId },
        '[MlmUserDeletedListener] Failed to detach deleted user from MLM closure tree',
      );
    }
  }

  private async clearDownlineReferrerId(userId: string): Promise<void> {
    try {
      const result = await this.users
        .createQueryBuilder()
        .update(User)
        .set({ referrerId: null })
        .where('referrer_id = :userId', { userId })
        .execute();

      const affected = result.affected ?? 0;
      if (affected > 0) {
        this.logger.info(
          { userId, affected },
          '[MlmUserDeletedListener] Cleared referrer_id on direct downline of deleted user',
        );
      }
    } catch (err) {
      this.logger.error(
        { err, userId },
        '[MlmUserDeletedListener] Failed to clear referrer_id on downline of deleted user',
      );
    }
  }
}
