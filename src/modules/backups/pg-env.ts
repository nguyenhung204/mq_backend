/**
 * X-06: build the libpq environment for pg_dump from DATABASE_URL so the
 * password never appears in argv (visible in `ps`, error messages, logs).
 *
 * Errors here are deliberately generic: they never carry the URL, the
 * password or a parameter value (a thrown `ERR_INVALID_URL` would hold the
 * whole input, and pino serialises it).
 *
 * Supported URL parameters: sslmode, ssl=true, sslrootcert, sslcert, sslkey,
 * connect_timeout, host (socket directory / host), port, user, password, dbname. Any other
 * parameter is rejected by name instead of being silently dropped.
 */
const PARAM_TO_ENV: Record<string, string> = {
  sslmode: 'PGSSLMODE',
  sslrootcert: 'PGSSLROOTCERT',
  sslcert: 'PGSSLCERT',
  sslkey: 'PGSSLKEY',
  connect_timeout: 'PGCONNECT_TIMEOUT',
};

export function buildPgEnv(databaseUrl: string): NodeJS.ProcessEnv {
  let u: URL;
  // `postgres://user:pw@/db?host=/socket` (empty host with credentials) is
  // legal for libpq but not for WHATWG URL: parse it with a placeholder host
  let emptyHost = false;
  const normalised = databaseUrl.replace(
    /^(postgres(?:ql)?:\/\/[^/?#@]*@)(?=[/?#]|$)/,
    (m) => {
      emptyHost = true;
      return `${m}placeholder.invalid`;
    },
  );
  try {
    u = new URL(normalised);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL connection URL');
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// scheme');
  }
  const decode = (v: string): string => {
    try {
      return decodeURIComponent(v);
    } catch {
      throw new Error('DATABASE_URL contains an invalid percent-escape');
    }
  };

  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH };
  // IPv6 hosts come bracketed from WHATWG URL; libpq wants them bare
  const host = decode(u.hostname).replace(/^\[(.*)\]$/, '$1');
  if (host && !emptyHost) env.PGHOST = host;
  if (u.port) env.PGPORT = u.port;
  const db = decode(u.pathname.replace(/^\//, ''));
  if (db) env.PGDATABASE = db;
  if (u.username) env.PGUSER = decode(u.username);
  if (u.password) env.PGPASSWORD = decode(u.password);

  for (const [name, value] of u.searchParams) {
    if (name === 'ssl') {
      if (value === 'true' || value === '1') env.PGSSLMODE = env.PGSSLMODE ?? 'require';
      else if (value !== 'false' && value !== '0') {
        throw new Error('DATABASE_URL parameter "ssl" must be true or false');
      }
    } else if (name === 'host') {
      env.PGHOST = value; // ?host=/var/run/postgresql style
    } else if (name === 'port') {
      env.PGPORT = value;
    } else if (name === 'user') {
      env.PGUSER = value;
    } else if (name === 'password') {
      env.PGPASSWORD = value;
    } else if (name === 'dbname') {
      env.PGDATABASE = value;
    } else if (PARAM_TO_ENV[name]) {
      env[PARAM_TO_ENV[name]] = value;
    } else {
      throw new Error(`DATABASE_URL parameter "${name.slice(0, 40)}" is not supported for backups`);
    }
  }
  return env;
}
