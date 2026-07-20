import { Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  AuditAction,
  AuditLogRecord,
  AuditOutcome,
  MemoryStore,
} from '../../infra/memory/memory.store';
import { AuthPrismaStore } from '../auth/persistence/auth-prisma.store';

@Injectable()
export class AuditService {
  constructor(
    private readonly store: MemoryStore,
    @Optional() private readonly prismaStore?: AuthPrismaStore,
  ) {}

  private usePrisma(): boolean {
    return this.prismaStore?.active() === true;
  }

  async append(input: {
    action: AuditAction;
    actorId?: string | null;
    targetUserId: string;
    outcome: AuditOutcome;
    metadata?: Record<string, unknown> | null;
    ipAddress?: string | null;
  }): Promise<AuditLogRecord> {
    const row: AuditLogRecord = {
      id: randomUUID(),
      action: input.action,
      actorId: input.actorId ?? null,
      targetUserId: input.targetUserId,
      outcome: input.outcome,
      metadata: input.metadata ?? null,
      ipAddress: input.ipAddress ?? null,
      createdAt: new Date(),
    };
    this.store.audits.push(row);
    if (this.usePrisma()) {
      void this.prismaStore!.appendAuditLog(row).catch(() => undefined);
    }
    return row;
  }

  listForTarget(userId: string): AuditLogRecord[] {
    return this.store.audits.filter((a) => a.targetUserId === userId);
  }
}
