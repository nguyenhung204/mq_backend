import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request, Response } from 'express';
import { Observable, from, of, throwError } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import {
  IDEMPOTENCY_HEADER,
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_TTL_SECONDS,
} from '../constants/idempotency.constants';
import { RedisKeys } from '../constants/redis-keys';
import { IDEMPOTENT_KEY, IDEMPOTENT_OPTIONAL, IDEMPOTENT_REDACT_KEY } from '../decorators/idempotent.decorator';
import {
  IdempotencyKeyRequiredException,
  IdempotencyKeyReuseMismatchException,
  IdempotencyRequestInProgressException,
  UnauthorizedAccessException,
} from '../errors/domain.exceptions';
import { RedisService } from '../../infra/redis/redis.service';
import { hashRequestBody } from '../idempotency/hash-request-body';

type IdempotencyRecord =
  | { status: 'in_progress'; bodyHash: string }
  | {
      status: 'completed';
      bodyHash: string;
      statusCode: number;
      body: unknown;
    };

/** A copy of `body` with the values at the dot `paths` set to null (the original is returned untouched to the caller). */
export function redactPaths(body: unknown, paths: string[]): unknown {
  if (paths.length === 0 || typeof body !== 'object' || body === null) return body;
  const copy = structuredClone(body) as Record<string, unknown>;
  for (const path of paths) {
    const keys = path.split('.');
    let cur: unknown = copy;
    for (const k of keys.slice(0, -1)) {
      if (typeof cur !== 'object' || cur === null) break;
      cur = (cur as Record<string, unknown>)[k];
    }
    const last = keys[keys.length - 1];
    if (typeof cur === 'object' && cur !== null && last in (cur as object)) (cur as Record<string, unknown>)[last] = null;
  }
  return copy;
}

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const enabled = this.reflector.getAllAndOverride<boolean | typeof IDEMPOTENT_OPTIONAL>(IDEMPOTENT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!enabled) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<
      Request & { user?: { id?: string }; body?: unknown }
    >();
    const response = http.getResponse<Response>();

    if (enabled === IDEMPOTENT_OPTIONAL && request.headers[IDEMPOTENCY_HEADER] === undefined) {
      return next.handle();
    }
    const clientKey = this.readClientKey(request);
    const userId = request.user?.id;
    if (!userId) {
      throw new UnauthorizedAccessException();
    }

    const method = request.method.toUpperCase();
    const path = (request.originalUrl ?? request.url).split('?')[0];
    const redisKey = RedisKeys.idempotency(userId, method, path, clientKey);
    const bodyHash = hashRequestBody(request.body);
    const redactList =
      this.reflector.getAllAndOverride<string[]>(IDEMPOTENT_REDACT_KEY, [context.getHandler(), context.getClass()]) ?? [];

    return from(this.resolveOrLock(redisKey, bodyHash)).pipe(
      mergeMap((outcome) => {
        if (outcome.kind === 'replay') {
          response.status(outcome.statusCode);
          return of(outcome.body);
        }
        return next.handle().pipe(
          mergeMap((body) =>
            from(
              this.redis.setJson(
                redisKey,
                {
                  status: 'completed',
                  bodyHash,
                  statusCode: response.statusCode || 200,
                  body: redactPaths(body, redactList),
                } satisfies IdempotencyRecord,
                IDEMPOTENCY_TTL_SECONDS,
              ),
            ).pipe(mergeMap(() => of(body))),
          ),
          catchError((err: unknown) =>
            from(this.redis.del(redisKey)).pipe(
              mergeMap(() => throwError(() => err)),
            ),
          ),
        );
      }),
    );
  }

  private readClientKey(request: Request): string {
    const raw = request.headers[IDEMPOTENCY_HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new IdempotencyKeyRequiredException();
    }
    const key = value.trim();
    if (
      key.length > IDEMPOTENCY_KEY_MAX_LENGTH ||
      !/^[A-Za-z0-9._-]+$/.test(key)
    ) {
      throw new IdempotencyKeyRequiredException();
    }
    return key;
  }

  private async resolveOrLock(
    redisKey: string,
    bodyHash: string,
  ): Promise<
    | { kind: 'proceed' }
    | { kind: 'replay'; statusCode: number; body: unknown }
  > {
    const existing = await this.redis.getJson<IdempotencyRecord>(redisKey);
    if (existing) {
      return this.handleExisting(existing, bodyHash);
    }

    const acquired = await this.redis.setNxJson(
      redisKey,
      { status: 'in_progress', bodyHash } satisfies IdempotencyRecord,
      IDEMPOTENCY_TTL_SECONDS,
    );
    if (acquired) {
      return { kind: 'proceed' };
    }

    const raced = await this.redis.getJson<IdempotencyRecord>(redisKey);
    if (!raced) {
      throw new IdempotencyRequestInProgressException();
    }
    return this.handleExisting(raced, bodyHash);
  }

  private handleExisting(
    existing: IdempotencyRecord,
    bodyHash: string,
  ):
    | { kind: 'proceed' }
    | { kind: 'replay'; statusCode: number; body: unknown } {
    if (existing.bodyHash !== bodyHash) {
      throw new IdempotencyKeyReuseMismatchException();
    }
    if (existing.status === 'in_progress') {
      throw new IdempotencyRequestInProgressException();
    }
    return {
      kind: 'replay',
      statusCode: existing.statusCode,
      body: existing.body,
    };
  }
}
