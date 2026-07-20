import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, map } from 'rxjs';
import { RESPONSE_MESSAGE_KEY } from '../decorators/response-message.decorator';

export interface ApiResponseBody<T = unknown> {
  statusCode: number;
  message: string;
  data: T;
}

@Injectable()
export class ResponseInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Observable<ApiResponseBody> {
    const http = context.switchToHttp();
    const response = http.getResponse<{ statusCode: number }>();
    const defaultMessage =
      this.reflector.getAllAndOverride<string>(RESPONSE_MESSAGE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? 'Success';

    return next.handle().pipe(
      map((body: unknown) => {
        const statusCode = response.statusCode || 200;

        if (this.isApiResponse(body)) {
          return {
            statusCode: body.statusCode ?? statusCode,
            message: body.message,
            data: body.data ?? null,
          };
        }

        if (this.isMessagePayload(body)) {
          return {
            statusCode,
            message: body.message,
            data: body.data ?? null,
          };
        }

        return {
          statusCode,
          message: defaultMessage,
          data: body ?? null,
        };
      }),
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
  ): body is { message: string; data?: unknown } {
    return (
      typeof body === 'object' &&
      body !== null &&
      'message' in body &&
      typeof (body as { message: unknown }).message === 'string'
    );
  }
}
