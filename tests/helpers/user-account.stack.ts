import { MemoryStore } from '../../src/infra/memory/memory.store';
import { RedisClientService } from '../../src/common/redis/redis.module';
import { MailQueueService } from '../../src/common/mail/mail.processor';
import { StorageService } from '../../src/common/storage/storage.service';
import { AuditService } from '../../src/modules/users/audit.service';
import { AuthRepository } from '../../src/modules/auth/auth.repository';
import { OtpService } from '../../src/modules/auth/otp.service';
import { SessionService } from '../../src/modules/auth/session.service';
import { AuthService } from '../../src/modules/auth/auth.service';
import { UsersRepository } from '../../src/modules/users/users.repository';
import { UsersService } from '../../src/modules/users/users.service';

export function createUserAccountStack() {
  const store = new MemoryStore();
  store.seedDefaultRoles();
  const redis = new RedisClientService(store);
  const mail = new MailQueueService(store);
  const audit = new AuditService(store);
  const authRepo = new AuthRepository(store);
  const otp = new OtpService(redis, store);
  const sessions = new SessionService(store, redis);
  const auth = new AuthService(authRepo, otp, sessions, mail, audit, redis);
  const usersRepo = new UsersRepository(authRepo, store);
  const storage = new StorageService(store);
  const users = new UsersService(usersRepo, sessions, otp, mail, audit, storage);
  return { store, redis, mail, audit, authRepo, otp, sessions, auth, usersRepo, users, storage };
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
