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
import { ErrorCode } from '../errors/error-codes';

const UPLOAD_MAX_MB = 5;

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
      const code = isTooLarge
        ? ErrorCode.FILE_TOO_LARGE
        : ErrorCode.INVALID_FILE;
      const message = isTooLarge
        ? `File must be smaller than ${UPLOAD_MAX_MB}MB`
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
          ? (body as {
              error: { code?: string; message?: string; details?: unknown };
            }).error
          : null;

      const rawMessage =
        errorPayload?.message ??
        (typeof body === 'string'
          ? body
          : ((body as { message?: string | string[] }).message ??
            'Request failed'));

      const isValidationArray = Array.isArray(rawMessage);
      const normalizedMessage = isValidationArray
        ? rawMessage.join(', ')
        : rawMessage;

      const code =
        errorPayload?.code ??
        (isValidationArray
          ? ErrorCode.VALIDATION_ERROR
          : this.fallbackCode(statusCode));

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
        data: {
          code,
          ...(errorPayload?.details !== undefined
            ? { details: errorPayload.details }
            : {}),
        },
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
      data: { code: ErrorCode.INTERNAL_SERVER_ERROR },
    });
  }

  private fallbackCode(statusCode: number): ErrorCode {
    switch (statusCode as HttpStatus) {
      case HttpStatus.BAD_REQUEST:
        return ErrorCode.BAD_REQUEST;
      case HttpStatus.UNAUTHORIZED:
        return ErrorCode.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCode.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCode.NOT_FOUND;
      case HttpStatus.TOO_MANY_REQUESTS:
        return ErrorCode.TOO_MANY_REQUESTS;
      default:
        return ErrorCode.INTERNAL_SERVER_ERROR;
    }
  }
}
