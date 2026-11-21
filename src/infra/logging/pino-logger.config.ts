import { ConfigService } from '@nestjs/config';
import { IncomingMessage, ServerResponse } from 'http';
import { Params } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { Options } from 'pino-http';

/**
 * Paths pino redacts. Bank data (S4) is covered at the top level, one and two
 * wildcard levels deep, and under audit meta/before/after. Anything nested
 * deeper than that is NOT covered: do not log whole payout/shop/RMA objects.
 */
export const LOG_REDACT_OPTIONS = {
  paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.body.password',
      'req.body.currentPassword',
      'req.body.newPassword',
      'req.body.otp',
      'req.body.code',
      'req.body.refreshToken',
      'req.body.accessToken',
      'req.body.pin',
      // C4: a one-time sub-account invite token is a bearer credential (register body, create response, query)
      'req.body.inviteToken',
      'req.query.invite',
      'req.query.inviteToken',
      'inviteToken',
      '*.inviteToken',
      'data.token',
      'otp',
      'password',
      'passwordHash',
      'refreshToken',
      'accessToken',
      // S4: bank account data must never reach logs
      'accountNumber',
      'bankInfo',
      '*.accountNumber',
      '*.bankInfo',
      '*.*.accountNumber',
      '*.*.bankInfo',
      'meta.bankInfo.accountNumber',
      'before.bankInfo.accountNumber',
      'after.bankInfo.accountNumber',
  ],
  censor: '[Redacted]',
};

type ReqWithId = IncomingMessage & {
  id?: string;
  method?: string;
  url?: string;
  originalUrl?: string;
  query?: unknown;
  params?: unknown;
  headers: IncomingMessage['headers'] & { 'x-request-id'?: string };
};

function isDev(config: ConfigService): boolean {
  return config.get<string>('nodeEnv') !== 'production';
}

function buildPrettyTransport(): Options['transport'] {
  return {
    target: 'pino-pretty',
    options: {
      colorize: true,
      levelFirst: true,
      translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
      ignore: 'pid,hostname',
      singleLine: false,
      messageFormat: '{if context}[{context}] {end}{msg}',
      errorLikeObjectKeys: ['err', 'error'],
    },
  };
}

function httpMessage(
  req: ReqWithId,
  res: ServerResponse,
  suffix?: string,
): string {
  const method = req.method ?? '-';
  const url = req.originalUrl ?? req.url ?? '-';
  const status = res.statusCode;
  return suffix
    ? `${method} ${url} → ${status} ${suffix}`
    : `${method} ${url} → ${status}`;
}

export function buildPinoParams(config: ConfigService): Params {
  const level = config.get<string>('logLevel') ?? 'info';

  return {
    pinoHttp: {
      level,
      genReqId: (req: ReqWithId, res: ServerResponse) => {
        const existing = req.headers['x-request-id'];
        const id = typeof existing === 'string' && existing ? existing : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: {
        ignore: (req: ReqWithId) => {
          const url = req.originalUrl ?? req.url ?? '';
          return url.startsWith('/docs') || url === '/favicon.ico';
        },
      },
      customLogLevel: (
        _req: IncomingMessage,
        res: ServerResponse,
        err?: Error,
      ) => {
        if (err || res.statusCode >= 500) {
          return 'error';
        }
        if (res.statusCode >= 400) {
          return 'warn';
        }
        return 'info';
      },
      customSuccessMessage: (req: ReqWithId, res: ServerResponse) =>
        httpMessage(req, res),
      customErrorMessage: (req: ReqWithId, res: ServerResponse, err: Error) =>
        httpMessage(req, res, err.message),
      customProps: (req: ReqWithId) => ({
        requestId: req.id,
      }),
      serializers: {
        req: (req: ReqWithId) => ({
          id: req.id,
          method: req.method,
          url: req.originalUrl ?? req.url,
          query: req.query,
          params: req.params,
          userAgent: req.headers['user-agent'],
          contentType: req.headers['content-type'],
        }),
        res: (res: ServerResponse) => ({
          statusCode: res.statusCode,
        }),
      },
      redact: LOG_REDACT_OPTIONS,
      transport: isDev(config) ? buildPrettyTransport() : undefined,
    },
  };
}
