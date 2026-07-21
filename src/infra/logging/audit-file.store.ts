import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readdirSync,
  appendFileSync,
} from 'fs';
import { join } from 'path';
import { createInterface } from 'readline';

export type AuditOutcome = 'success' | 'failure' | 'denied';
export type AuditLevel = 'info' | 'warn' | 'error';

export interface AuditFileEntry {
  id: string;
  ts: string;
  level: AuditLevel;
  action: string;
  outcome: AuditOutcome;
  actor: { id: string | null; email: string | null };
  resource: { type: string | null; id: string | null };
  reason: string | null;
  meta?: Record<string, unknown>;
}

export interface AuditQueryFilter {
  page: number;
  pageSize: number;
  action?: string;
  actorId?: string;
  outcome?: AuditOutcome;
  resourceType?: string;
  from?: Date;
  to?: Date;
}

export interface AuditQueryResult {
  items: AuditFileEntry[];
  total: number;
  page: number;
  pageSize: number;
}

@Injectable()
export class AuditFileStore {
  private readonly dir: string;
  private readonly retentionDays: number;

  constructor(
    private readonly config: ConfigService,
    @InjectPinoLogger(AuditFileStore.name)
    private readonly logger: PinoLogger,
  ) {
    this.dir = this.config.get<string>('audit.dir') ?? 'logs/audit';
    this.retentionDays = this.config.get<number>('audit.retentionDays') ?? 30;
  }

  append(
    input: Omit<AuditFileEntry, 'id' | 'ts'> & { ts?: string },
  ): void {
    const entry: AuditFileEntry = {
      id: randomUUID(),
      ts: input.ts ?? new Date().toISOString(),
      level: input.level,
      action: input.action,
      outcome: input.outcome,
      actor: input.actor,
      resource: input.resource,
      reason: input.reason,
      meta: input.meta,
    };

    try {
      this.ensureDir();
      const filePath = this.filePathForDate(new Date(entry.ts));
      appendFileSync(filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    } catch (err) {
      this.logger.error(
        { err, action: entry.action },
        '[AuditFileStore] Failed to append audit entry',
      );
    }
  }

  async query(filter: AuditQueryFilter): Promise<AuditQueryResult> {
    const to = filter.to ?? new Date();
    const from =
      filter.from ??
      new Date(to.getTime() - this.retentionDays * 24 * 60 * 60 * 1000);

    const entries = await this.readRange(from, to);
    const filtered = entries.filter((entry) => {
      if (filter.action && !entry.action.includes(filter.action)) {
        return false;
      }
      if (filter.actorId && entry.actor.id !== filter.actorId) {
        return false;
      }
      if (filter.outcome && entry.outcome !== filter.outcome) {
        return false;
      }
      if (filter.resourceType && entry.resource.type !== filter.resourceType) {
        return false;
      }
      const ts = new Date(entry.ts).getTime();
      if (Number.isNaN(ts)) {
        return false;
      }
      if (ts < from.getTime() || ts > to.getTime()) {
        return false;
      }
      return true;
    });

    filtered.sort(
      (a, b) => new Date(b.ts).getTime() - new Date(a.ts).getTime(),
    );

    const start = (filter.page - 1) * filter.pageSize;
    const items = filtered.slice(start, start + filter.pageSize);

    return {
      items,
      total: filtered.length,
      page: filter.page,
      pageSize: filter.pageSize,
    };
  }

  private async readRange(from: Date, to: Date): Promise<AuditFileEntry[]> {
    this.ensureDir();
    const dates = this.enumerateDates(from, to);
    const entries: AuditFileEntry[] = [];

    for (const date of dates) {
      const filePath = this.filePathForDate(date);
      if (!existsSync(filePath)) {
        continue;
      }
      const dayEntries = await this.readFile(filePath);
      entries.push(...dayEntries);
    }

    return entries;
  }

  private async readFile(filePath: string): Promise<AuditFileEntry[]> {
    const entries: AuditFileEntry[] = [];
    const stream = createReadStream(filePath, { encoding: 'utf8' });
    const rl = createInterface({ input: stream, crlfDelay: Infinity });

    for await (const line of rl) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed) as AuditFileEntry;
        if (parsed?.id && parsed?.action && parsed?.ts) {
          entries.push(parsed);
        }
      } catch {
        this.logger.warn(
          { filePath },
          '[AuditFileStore] Skipped malformed audit line',
        );
      }
    }

    return entries;
  }

  private enumerateDates(from: Date, to: Date): Date[] {
    const dates: Date[] = [];
    const cursor = new Date(
      Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()),
    );
    const end = new Date(
      Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate()),
    );

    while (cursor.getTime() <= end.getTime()) {
      dates.push(new Date(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return dates;
  }

  private filePathForDate(date: Date): string {
    const yyyy = date.getUTCFullYear();
    const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(date.getUTCDate()).padStart(2, '0');
    return join(this.dir, `audit-${yyyy}-${mm}-${dd}.jsonl`);
  }

  private ensureDir(): void {
    if (!existsSync(this.dir)) {
      mkdirSync(this.dir, { recursive: true });
    }
  }

  /** Used in tests / diagnostics — list known audit files. */
  listFiles(): string[] {
    if (!existsSync(this.dir)) {
      return [];
    }
    return readdirSync(this.dir).filter((name) => name.endsWith('.jsonl'));
  }
}
