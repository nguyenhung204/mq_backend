/**
 * Persistence mode for MVP vs production DB path.
 * Order / commission / wallet / MLM adapters use Prisma when mode=prisma and connected.
 */
export type PersistenceMode = 'memory' | 'prisma';

export function getPersistenceMode(): PersistenceMode {
  const raw = (process.env.PERSISTENCE_MODE ?? 'memory').toLowerCase();
  return raw === 'prisma' ? 'prisma' : 'memory';
}

export const PERSISTENCE_MODE_TOKEN = 'PERSISTENCE_MODE';
