import { MemoryStore } from '../../src/infra/memory/memory.store';
import { RedisClientService } from '../../src/common/redis/redis.module';
import { MailQueueService } from '../../src/common/mail/mail.processor';
import { AuditService } from '../../src/modules/users/audit.service';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { OtpService } from '../../src/modules/auth/otp.service';
import { SessionService } from '../../src/modules/auth/session.service';
import { AuthService } from '../../src/modules/auth/auth.service';

/** Minimal stack for 001 registration flow tests. */
export function createUserAccountStack() {
  const store = new MemoryStore();
  store.seedDefaultRoles();
  const redis = new RedisClientService(store);
  const mail = new MailQueueService(store);
  const audit = new AuditService(store);
  const authRepo = new AuthRepository(store);
  const otp = new OtpService(redis, store);
  const sessions = new SessionService(store);
  const auth = new AuthService(authRepo, otp, sessions, mail, audit, redis);
  return { store, redis, mail, audit, authRepo, otp, sessions, auth };
}

export async function registerVerifiedBuyer(
  stack: ReturnType<typeof createUserAccountStack>,
  email = 'buyer@example.com',
  password = 'password123',
) {
  await stack.auth.register({ email, password, fullName: 'Buyer One' });
  const code = stack.otp.peekLastOtpFromMail(email);
  if (!code) throw new Error('OTP not queued');
  return stack.auth.verifyRegistrationOtp({ email, code });
}
