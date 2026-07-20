import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { MulterError } from 'multer';
import { InjectPinoLogger, PinoLogger } from 'nestjs-pino';
import { AVATAR_MAX_BYTES } from '../../modules/users/avatar.constants';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    @InjectPinoLogger(AllExceptionsFilter.name)
    private readonly logger: PinoLogger,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { id?: string }>();

    if (exception instanceof MulterError) {
      const isTooLarge = exception.code === 'LIMIT_FILE_SIZE';
      const statusCode = HttpStatus.BAD_REQUEST;
      const code = isTooLarge ? 'AVATAR_TOO_LARGE' : 'INVALID_AVATAR';
      const message = isTooLarge
        ? `Avatar must be smaller than ${Math.round(AVATAR_MAX_BYTES / (1024 * 1024))}MB`
        : exception.message;

      this.logger.warn(
        {
          requestId: request.id,
          method: request.method,
          path: request.originalUrl ?? request.url,
          statusCode,
          errorCode: code,
          multerCode: exception.code,
        },
        `HTTP ${statusCode} ${request.method} ${request.originalUrl ?? request.url} — ${code}`,
      );

      response.status(statusCode).json({
        statusCode,
        message,
        data: { code },
      });
      return;
    }

    if (exception instanceof HttpException) {
      const statusCode = exception.getStatus();
      const body = exception.getResponse();
      const errorPayload =
        typeof body === 'object' && body !== null && 'error' in body
          ? (body as { error: { code?: string; message?: string } }).error
          : null;

      const message =
        errorPayload?.message ??
        (typeof body === 'string'
          ? body
          : ((body as { message?: string | string[] }).message ??
            'Request failed'));

      const code =
        errorPayload?.code ??
        (HttpStatus[statusCode] as string | undefined) ??
        'HTTP_ERROR';

      const normalizedMessage = Array.isArray(message)
        ? message.join(', ')
        : message;

      this.logger.warn(
        {
          requestId: request.id,
          method: request.method,
          path: request.originalUrl ?? request.url,
          statusCode,
          errorCode: code,
          errorMessage: normalizedMessage,
        },
        `HTTP ${statusCode} ${request.method} ${request.originalUrl ?? request.url} — ${code}`,
      );

      response.status(statusCode).json({
        statusCode,
        message: normalizedMessage,
        data: { code },
      });
      return;
    }

    this.logger.error(
      {
        err: exception,
        requestId: request.id,
        method: request.method,
        path: request.originalUrl ?? request.url,
      },
      `Unhandled exception on ${request.method} ${request.originalUrl ?? request.url}`,
    );
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error',
      data: { code: 'INTERNAL_SERVER_ERROR' },
    });
  }
}
