import { AsyncLocalStorage } from 'async_hooks';

export type RequestContextStore = {
  actorIp: string | null;
  actorId: string | null;
  actorEmail: string | null;
};

export const requestContext = new AsyncLocalStorage<RequestContextStore>();

export function getRequestActorIp(): string | null {
  return requestContext.getStore()?.actorIp ?? null;
}

export function getRequestActorId(): string | null {
  return requestContext.getStore()?.actorId ?? null;
}

export function getRequestActorEmail(): string | null {
  return requestContext.getStore()?.actorEmail ?? null;
}
