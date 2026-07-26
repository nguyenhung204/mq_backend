import { AsyncLocalStorage } from 'async_hooks';

export type RequestContextStore = {
  actorIp: string | null;
};

export const requestContext = new AsyncLocalStorage<RequestContextStore>();

export function getRequestActorIp(): string | null {
  return requestContext.getStore()?.actorIp ?? null;
}
