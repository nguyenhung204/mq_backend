import { Injectable } from '@nestjs/common';
import { AuthRepository } from '../auth/auth.repository';
import { MemoryStore, UserRecord } from '../../infra/memory/memory.store';

/** Users-facing Prisma access — delegates to shared AuthRepository + MemoryStore. */
@Injectable()
export class UsersRepository {
  constructor(
    private readonly authRepo: AuthRepository,
    private readonly store: MemoryStore,
  ) {}

  findById(id: string): UserRecord | null {
    return this.authRepo.findUserById(id);
  }

  async resolveById(id: string): Promise<UserRecord | null> {
    return this.authRepo.resolveUserById(id);
  }

  findByEmail(email: string): UserRecord | null {
    return this.authRepo.findUserByEmail(email);
  }

  list(page: number, pageSize: number) {
    return this.authRepo.listUsers(page, pageSize);
  }

  lock(userId: string): UserRecord {
    return this.authRepo.updateUserStatus(userId, 'LOCKED', true);
  }

  unlock(userId: string): UserRecord {
    return this.authRepo.updateUserStatus(userId, 'ACTIVE', false);
  }

  softDelete(userId: string): { user: UserRecord; originalEmail: string } | null {
    return this.authRepo.softDeleteUser(userId);
  }

  updateProfile(
    userId: string,
    patch: Partial<Pick<UserRecord, 'fullName' | 'avatarUrl' | 'email'>>,
  ): UserRecord {
    return this.authRepo.updateProfile(userId, patch);
  }

  updatePassword(userId: string, passwordHash: string): void {
    this.authRepo.updatePassword(userId, passwordHash);
  }

  getCredential(userId: string) {
    return this.authRepo.findCredential(userId);
  }

  emit(name: string, payload: unknown): void {
    this.authRepo.emit(name, payload);
  }

  async grantRole(userId: string, roleCode: string): Promise<void> {
    await this.authRepo.grantRole(userId, roleCode);
  }

  get storeRef(): MemoryStore {
    return this.store;
  }
}
