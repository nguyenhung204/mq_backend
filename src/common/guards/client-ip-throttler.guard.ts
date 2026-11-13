import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ipBucket } from '../net/ip-bucket';

/**
 * Global throttler with one change: on the unauthenticated auth routes
 * (login, register, OTP, forgot-password) the client key is the IP BUCKET
 * (IPv4 address or IPv6 /64) instead of the raw address, so a client that
 * owns a /64 cannot rotate addresses to dodge the per-IP limit. IPv4 and
 * every other route behave exactly as before.
 */
@Injectable()
export class ClientIpThrottlerGuard extends ThrottlerGuard {
  protected getTracker(req: Record<string, any>): Promise<string> {
    const url: string = req.originalUrl ?? req.url ?? '';
    const raw: string = req.ip ?? '';
    return Promise.resolve(url.startsWith('/api/v1/auth') ? ipBucket(raw) : raw);
  }
}
