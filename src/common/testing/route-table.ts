import 'reflect-metadata';
import { ExecutionContext, RequestMethod } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as fs from 'fs';
import * as path from 'path';
import { Permission } from '../constants/permissions';
import { UserRole } from '../constants/user-role';
import { PERMISSIONS_KEY } from '../decorators/require-permissions.decorator';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { PermissionsGuard } from '../guards/permissions.guard';
import { RbacService } from '../rbac/rbac.service';

/**
 * The route table of the running app, read from the real Nest controller metadata (same enumeration as route-authz.spec):
 * every controller file under src, every handler with an HTTP method. `jwt` says whether JwtAuthGuard sits on the handler or
 * its class (a route without it is public).
 */
export interface RouteRow {
  key: string; // "POST /admin/payouts/:payoutId/approve"
  method: string;
  path: string;
  controller: string;
  handlerName: string;
  cls: new () => object;
  handler: () => void;
  permissions: Permission[];
  jwt: boolean;
  params: string[];
}

function controllerFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) controllerFiles(p, out);
    else if (p.endsWith('.controller.ts')) out.push(p);
  }
  return out;
}

const join = (...parts: string[]): string =>
  '/' + parts.map((p) => String(p ?? '').replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');

export function loadRouteTable(): RouteRow[] {
  const reflector = new Reflector();
  const rows: RouteRow[] = [];
  const srcRoot = path.join(__dirname, '..', '..');
  for (const file of controllerFiles(srcRoot).sort()) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const [name, value] of Object.entries(mod)) {
      if (typeof value !== 'function') continue;
      const cls = value as new () => object;
      const base: unknown = Reflect.getMetadata('path', cls);
      if (base === undefined) continue;
      const classGuards: unknown[] = Reflect.getMetadata('__guards__', cls) ?? [];
      for (const handlerName of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = (cls.prototype as Record<string, () => void>)[handlerName];
        if (handlerName === 'constructor' || typeof handler !== 'function') continue;
        const methodId: number | undefined = Reflect.getMetadata('method', handler);
        if (methodId === undefined) continue;
        const method = RequestMethod[methodId];
        const fullPath = join(base as string, Reflect.getMetadata('path', handler) as string);
        const handlerGuards: unknown[] = Reflect.getMetadata('__guards__', handler) ?? [];
        rows.push({
          key: `${method} ${fullPath}`,
          method,
          path: fullPath,
          controller: name,
          handlerName,
          cls,
          handler,
          permissions: reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [handler, cls]) ?? [],
          jwt: [...classGuards, ...handlerGuards].includes(JwtAuthGuard),
          params: [...fullPath.matchAll(/:(\w+)/g)].map((m) => m[1]),
        });
      }
    }
  }
  return rows;
}

const guard = new PermissionsGuard(new Reflector(), new RbacService());

/** What the real PermissionsGuard says for these roles on this route (isolated, fake context), the prediction the HTTP sweep compares to. */
export function guardAllows(r: RouteRow, roles: UserRole[]): boolean {
  const ctx = {
    getHandler: () => r.handler,
    getClass: () => r.cls,
    switchToHttp: () => ({ getRequest: () => ({ method: r.method, user: { id: 'u', roles } }) }),
  } as unknown as ExecutionContext;
  try {
    return guard.canActivate(ctx);
  } catch {
    return false;
  }
}
