import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Request } from 'express';
import { Observable } from 'rxjs';
import { AuthUser } from '../../modules/auth/strategies/jwt.strategy';
import { requestContext } from '../request-context';

/** audit_logs.actor_ip is varchar(64). */
export const MAX_ACTOR_IP_LENGTH = 64;

/**
 * Client IP for audit rows. Uses `req.ip`, which Express derives from
 * X-Forwarded-For only for the hops configured by TRUST_PROXY (default: none,
 * so the socket address). The raw header is client-controlled and must never
 * be read here. Truncated so a long value can never make the audit insert
 * fail.
 */
export function extractClientIp(req: Request): string | null {
  const ip = req.ip ?? req.socket?.remoteAddress ?? null;
  return ip ? ip.slice(0, MAX_ACTOR_IP_LENGTH) : null;
}

@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: AuthUser }>();
    const actor = req.user ?? null;
    return new Observable((subscriber) => {
      requestContext.run(
        {
          actorIp: extractClientIp(req),
          actorId: actor?.id ?? null,
          actorEmail: actor?.email ?? null,
        },
        () => {
          next.handle().subscribe({
            next: (v) => subscriber.next(v),
            error: (e) => subscriber.error(e),
            complete: () => subscriber.complete(),
          });
        },
      );
    });
  }
}
