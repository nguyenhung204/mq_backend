import { Injectable } from '@nestjs/common';
import { MemoryStore } from '../../../infra/memory/memory.store';
import { unauthorized } from '../../../common/errors/http.exceptions';
import { AccessPayload } from '../session.service';

/**
 * JWT strategy helper: validates sessionVersion against live user (research.md).
 * Used by JwtAuthGuard after SessionService.verifyAccess, and available for Passport wiring.
 */
@Injectable()
export class JwtStrategy {
  constructor(private readonly store: MemoryStore) {}

  validatePayload(payload: AccessPayload): AccessPayload {
    const user = this.store.users.get(payload.sub);
    if (!user) throw unauthorized('UNAUTHORIZED', 'Unauthorized');
    if (user.status === 'LOCKED') {
      throw unauthorized('ACCOUNT_LOCKED', 'Account is locked');
    }
    if (user.status === 'DELETED') {
      throw unauthorized('ACCOUNT_DELETED', 'Account has been deleted');
    }
    if (user.sessionVersion !== payload.sessionVersion) {
      throw unauthorized('SESSION_REVOKED', 'Session revoked');
    }
    return payload;
  }
}
