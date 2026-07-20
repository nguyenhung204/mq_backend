import { PrismaService } from '../../prisma/prisma.service';
import { getPersistenceMode } from './persistence.mode';

/** True when adapters should read/write PostgreSQL via Prisma. */
export function usePrismaPersistence(prisma: PrismaService | null | undefined): boolean {
  return (
    getPersistenceMode() === 'prisma' &&
    prisma != null &&
    prisma.isConnected()
  );
}
