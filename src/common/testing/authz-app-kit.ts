import { randomUUID } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { DataSource } from 'typeorm';

/**
 * Area E kit: the REAL AppModule (every guard, interceptor, filter, pipe of production) over a throwaway schema of the test
 * Postgres (TEST_DB_URL) and Redis (TEST_REDIS_URL). Only three things are swapped, all of them infrastructure:
 *   - StorageService keeps its code but points at a dead endpoint with dummy keys and skips its bucket bootstrap (no MinIO credentials are read),
 *   - the throttler STORAGE (a sweep of hundreds of requests from one IP would otherwise answer 429; the guard itself stays),
 *   - mail goes to the `noop` provider (env), so no e-mail leaves the machine.
 * Crons, intervals and timeouts are stopped after init so nothing runs behind a test.
 *
 * ENV ORDER: the variables are set here, BEFORE the app module is imported (dynamic import), so a developer .env cannot win:
 * ConfigModule never overrides a variable that is already set. HTTP wiring comes from the production `configureHttp`
 * (cookie parser, `api/v1` prefix, CORS, CSRF Origin check, the whitelist + forbidNonWhitelisted ValidationPipe). CSRF is OFF
 * (NODE_ENV=test, CSRF_ORIGIN_CHECK unset) because every request here is a Bearer request, which the check never covers.
 */
export const API = '/api/v1';
const jwtService = new JwtService({});
/** signs an access token like the app does ({sub, email}); `expiresIn` may be negative seconds for an already expired token */
export const signToken = (id: string, email: string, secret: string, expiresIn: string | number): string =>
  jwtService.sign({ sub: id, email }, { secret, expiresIn: expiresIn as never });
export const JWT_SECRET = 'authz-kit-access-secret-0123456789-abcdef';

export interface Actor {
  id: string;
  email: string;
  roles: string[];
  shopId: string | null;
  token: string;
}

export interface CallOpts {
  body?: unknown;
  query?: Record<string, string | number | boolean>;
  /** Default: a fresh key on every mutating request, so the idempotency interceptor lets the request reach the service. */
  idempotencyKey?: string | null;
  headers?: Record<string, string>;
  /** multipart upload of a 1x1 PNG under this field name (the handler is never expected to store it: storage is a dead endpoint) */
  file?: { field: string };
}

export interface Res {
  status: number;
  body: any;
  text: string;
  headers: Record<string, string>;
}

export interface AuthzApp {
  ds: DataSource;
  schema: string;
  baseUrl: string;
  call: (actor: Actor | null, method: string, path: string, opts?: CallOpts) => Promise<Res>;
  mkUser: (o?: Partial<{ id: string; email: string; roles: string[]; status: string; shopId: string | null; regionCode: string; fullName: string }>) => Promise<Actor>;
  actorFor: (id: string) => Promise<Actor>;
  /** insert one row with the given snake_case columns; returns the generated/explicit id (or undefined when the table has none) */
  ins: (table: string, row: Record<string, unknown>) => Promise<string>;
  /** every object the app tried to store (exports, images): the dead storage endpoint never receives them, the test reads them here */
  uploads: Array<{ key: string; body: Buffer; contentType: string }>;
  throttled: () => number;
  /** any provider of the running app (strict:false) */
  get: <T>(token: new (...args: never[]) => T) => T;
  close: () => Promise<void>;
}

const SKIP_COLS = new Set<string>();
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

export async function bootAuthzApp(tag: string): Promise<AuthzApp> {
  const base = process.env.TEST_DB_URL as string;
  const redis = process.env.TEST_REDIS_URL as string;
  if (!base || !redis) throw new Error('TEST_DB_URL and TEST_REDIS_URL are required');
  const schema = `authz_${tag}_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new DataSource({ type: 'postgres', url: base, extra: { max: 1 } });
  await admin.initialize();
  await admin.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp" SCHEMA public').catch(() => undefined);
  // the extension must live in `public` (on the search path of every schema): one created inside a dropped schema would break uuid_generate_v4()
  const ext = (await admin.query(`SELECT n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'uuid-ossp'`)) as Array<{ nspname: string }>;
  if (ext[0]?.nspname !== 'public') throw new Error(`uuid-ossp is installed in schema ${ext[0]?.nspname ?? '(none)'}, not public: DROP EXTENSION "uuid-ossp" CASCADE in the test database and rerun`);
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.destroy();

  const sep = base.includes('?') ? '&' : '?';
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: `${base}${sep}options=-c%20search_path%3D${schema}%2Cpublic`,
    REDIS_URL: redis,
    JWT_ACCESS_SECRET: JWT_SECRET,
    JWT_REFRESH_SECRET: 'authz-kit-refresh-secret-0123456789-abcdef',
    TYPEORM_SYNC: 'true',
    MAIL_PROVIDER: 'noop',
    STORAGE_PROVIDER: 'minio',
    S3_ENDPOINT: 'http://127.0.0.1:1',
    S3_ACCESS_KEY: 'authz-kit',
    S3_SECRET_KEY: 'authz-kit',
    S3_FORCE_PATH_STYLE: 'true',
    STORAGE_BUCKET: 'authz-kit',
    STORAGE_PUBLIC_URL: 'http://127.0.0.1:1/authz-kit',
    LOG_LEVEL: process.env.AUTHZ_LOG ?? 'silent',
    ENABLE_SWAGGER: 'false',
  });
  delete process.env.CSRF_ORIGIN_CHECK;

  // dynamic imports AFTER the env is in place
  const { Test } = await import('@nestjs/testing');
  const { ThrottlerStorage } = await import('@nestjs/throttler');
  const { SchedulerRegistry } = await import('@nestjs/schedule');
  const { AppModule } = await import('../../app.module');
  const { StorageService } = await import('../../infra/storage/storage.service');
  const { configureHttp } = await import('../../http-setup');
  const { RedisService } = await import('../../infra/redis/redis.service');

  // real StorageService (URL signing is offline) pointed at a dead endpoint; only its bucket bootstrap is switched off
  (StorageService.prototype as { onModuleInit: () => Promise<void> }).onModuleInit = async () => undefined;
  const uploads: AuthzApp['uploads'] = [];
  (StorageService.prototype as unknown as { uploadObject: (k: string, b: Buffer, c: string) => Promise<string> }).uploadObject = async function (this: { getPublicUrl: (k: string) => string }, key, body, contentType) {
    uploads.push({ key, body, contentType });
    return this.getPublicUrl(key);
  };
  let throttledCount = 0;
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ThrottlerStorage)
    .useValue({
      increment: async () => ({ totalHits: 1, timeToExpire: 60, isBlocked: false, timeToBlockExpire: 0 }),
    })
    .compile();
  const app = mod.createNestApplication({ logger: false });
  configureHttp(app as never, {
    corsOrigins: ['http://localhost:3001'],
    nodeEnv: 'test',
    csrfEnv: undefined,
    logger: { warn: () => undefined },
  });
  await app.init();
  const registry = app.get(SchedulerRegistry);
  for (const [, job] of registry.getCronJobs()) void job.stop();
  for (const name of registry.getIntervals()) registry.deleteInterval(name);
  for (const name of registry.getTimeouts()) registry.deleteTimeout(name);
  await app.listen(0, '127.0.0.1');
  const addr = app.getHttpServer().address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  // prove we are on the test Redis (56379) and not a developer instance
  const rport = (app.get(RedisService).raw.options as { port?: number }).port;
  if (rport !== Number(new URL(redis).port)) throw new Error(`app redis port ${rport} != ${redis}`);
  const ds = app.get(DataSource);
  const dbName = (await ds.query('select current_database() d, current_schema() s'))[0] as { d: string; s: string };
  if (dbName.s !== schema) throw new Error(`app is on schema ${dbName.s}, expected ${schema}`);
  await ds.query(`INSERT INTO regions (code, name, iana_tz) VALUES ('TW','Taiwan','Asia/Taipei'),('VN','Vietnam','Asia/Ho_Chi_Minh') ON CONFLICT DO NOTHING`);

  const sign = (id: string, email: string) => signToken(id, email, JWT_SECRET, '2h');

  const ins = async (table: string, row: Record<string, unknown>): Promise<string> => {
    const cols = Object.keys(row).filter((c) => !SKIP_COLS.has(c));
    const vals = cols.map((c) => {
      const v = row[c];
      return v !== null && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v;
    });
    const sql = `INSERT INTO "${table}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`;
    const r = (await ds.query(sql, vals)) as Array<Record<string, unknown>>;
    return (r[0]?.id as string) ?? '';
  };

  const mkUser: AuthzApp['mkUser'] = async (o = {}) => {
    const id = o.id ?? randomUUID();
    const email = o.email ?? `u${id.slice(0, 8)}@authz.test`;
    const roles = o.roles ?? ['BUYER'];
    await ins('users', {
      id,
      email,
      password_hash: 'x',
      full_name: o.fullName ?? `Name ${id.slice(0, 6)}`,
      roles: roles.join(','),
      status: o.status ?? 'ACTIVE',
      shop_id: o.shopId ?? null,
      region_code: o.regionCode ?? 'TW',
    });
    // closure self row, as every real account has
    await ds.query(`INSERT INTO mlm_closure (ancestor_id, descendant_id, depth) VALUES ($1,$1,0) ON CONFLICT DO NOTHING`, [id]);
    return { id, email, roles, shopId: o.shopId ?? null, token: sign(id, email) };
  };
  const actorFor = async (id: string): Promise<Actor> => {
    const u = (await ds.query('select id,email,roles,shop_id from users where id=$1', [id]))[0] as { id: string; email: string; roles: string; shop_id: string | null };
    return { id, email: u.email, roles: u.roles.split(','), shopId: u.shop_id, token: sign(id, u.email) };
  };

  const call: AuthzApp['call'] = async (actor, method, path, opts = {}) => {
    const m = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    let req = request(baseUrl)[m](`${API}${path}`);
    if (actor) req = req.set('Authorization', `Bearer ${actor.token}`);
    const mutating = m !== 'get';
    const key = opts.idempotencyKey === undefined ? (mutating ? randomUUID() : null) : opts.idempotencyKey;
    if (key) req = req.set('Idempotency-Key', key);
    for (const [k, v] of Object.entries(opts.headers ?? {})) req = req.set(k, v);
    if (opts.query) req = req.query(opts.query);
    if (opts.file) req = req.attach(opts.file.field, PNG_1X1, { filename: 'probe.png', contentType: 'image/png' });
    else if (opts.body !== undefined && mutating) req = req.send(opts.body as object);
    const res = await req.buffer(true).parse((r, cb) => {
      let data = '';
      r.setEncoding('utf8');
      r.on('data', (c: string) => (data += c));
      r.on('end', () => cb(null, data));
    });
    const text = typeof res.body === 'string' ? res.body : '';
    // only the framework throttler counts: a domain rule may legitimately answer 429 (e.g. the sub-account creation budget)
    if (res.status === 429 && /throttler/i.test(text)) throttledCount += 1;
    let body: any = text;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      /* csv / plain text */
    }
    return { status: res.status, body, text, headers: res.headers as Record<string, string> };
  };

  return {
    ds,
    schema,
    baseUrl,
    call,
    mkUser,
    actorFor,
    ins,
    uploads,
    get: <T>(token: new (...args: never[]) => T): T => app.get(token as never, { strict: false }) as T,
    throttled: () => throttledCount,
    close: async () => {
      await app.close();
      const d = new DataSource({ type: 'postgres', url: base, extra: { max: 1 } });
      await d.initialize();
      await d.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await d.destroy();
    },
  };
}

/** The error envelope of the app with the per-request noise removed, to compare two failures byte for byte. */
export function errShape(r: Res): { status: number; code: string | null; message: unknown } {
  return { status: r.status, code: r.body?.data?.code ?? null, message: r.body?.message ?? null };
}

export const uuid = (): string => randomUUID();
