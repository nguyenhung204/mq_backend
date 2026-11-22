import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
  StreamableFile,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { from, Observable, of, switchMap } from 'rxjs';
import { Readable } from 'stream';
import { StorageService } from '../../infra/storage/storage.service';
import { RESPONSE_MESSAGE_KEY } from '../decorators/response-message.decorator';
import { PaginatedData, PaginationMeta } from '../pagination';
import { buildPrivateKeyPolicy } from './private-key-policy';

export interface ApiResponseBody<T = unknown> {
  statusCode: number;
  message: string;
  data: T;
  meta?: PaginationMeta;
}

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly storage: StorageService,
  ) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponseBody> {
    const http = context.switchToHttp();
    const response = http.getResponse<{ statusCode: number }>();
    const request = http.getRequest<{
      originalUrl?: string;
      url?: string;
      user?: { id?: string };
    }>();
    const canSign = buildPrivateKeyPolicy(
      request.originalUrl ?? request.url,
      request.user?.id,
    );
    const defaultMessage =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'Success';

    return next.handle().pipe(
      switchMap((body: unknown) => {
        // C2 fix: a stream or a binary body is the response itself (CSV exports, files). Wrapping it in the JSON
        // envelope serialised the stream object instead of its bytes and the download never started.
        if (body instanceof StreamableFile || body instanceof Readable || Buffer.isBuffer(body)) {
          return of(body as unknown as ApiResponseBody);
        }
        const statusCode = response.statusCode || 200;
        let enveloped: ApiResponseBody;

        if (this.isApiResponse(body)) {
          enveloped = this.withPagination({
            statusCode: body.statusCode ?? statusCode,
            message: body.message,
            data: body.data ?? null,
            meta: body.meta,
          });
        } else if (this.isMessagePayload(body)) {
          enveloped = this.withPagination({
            statusCode,
            message: body.message,
            data: body.data ?? null,
            meta: body.meta,
          });
        } else {
          enveloped = this.withPagination({
            statusCode,
            message: defaultMessage,
            data: body ?? null,
          });
        }

        return from(
          this.storage.signPrivateUrlsIn(enveloped.data, canSign).then((data) => ({
            ...enveloped,
            data,
          })),
        );
      }),
    );
  }

  /**
   * Flatten `{ items, meta }` (from toPaginatedData) so the envelope is:
   * `{ statusCode, message, data: items[], meta }` — matches list contracts.
   */
  private withPagination(body: ApiResponseBody): ApiResponseBody {
    if (body.meta !== undefined) {
      return body;
    }

    if (!this.isPaginatedData(body.data)) {
      return body;
    }

    return {
      statusCode: body.statusCode,
      message: body.message,
      data: body.data.items,
      meta: body.data.meta,
    };
  }

  private isPaginatedData(value: unknown): value is PaginatedData<unknown> {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const candidate = value as Record<string, unknown>;
    if (!Array.isArray(candidate.items) || typeof candidate.meta !== 'object') {
      return false;
    }
    if (candidate.meta === null) {
      return false;
    }
    const meta = candidate.meta as Record<string, unknown>;
    return (
      typeof meta.page === 'number' &&
      typeof meta.pageSize === 'number' &&
      typeof meta.total === 'number'
    );
  }

  private isApiResponse(body: unknown): body is ApiResponseBody {
    return (
      typeof body === 'object' &&
      body !== null &&
      'statusCode' in body &&
      'message' in body &&
      'data' in body
    );
  }

  private isMessagePayload(
    body: unknown,
  ): body is { message: string; data?: unknown; meta?: PaginationMeta } {
    return (
      typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof body.message === 'string'
    );
  }
}
