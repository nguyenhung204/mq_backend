import { DataSource, DataSourceOptions } from 'typeorm';

const schemas = new WeakMap<DataSource, string>();

/**
 * DB-gated specs share one throwaway database (TEST_DB_URL) and jest runs spec
 * files in parallel, so each spec works in its own schema: dropped and
 * recreated here, selected through search_path, dropped again by the caller.
 */
export async function openScratchDb(
  base: string,
  extra: Partial<DataSourceOptions> = {},
): Promise<DataSource> {
  // unique per run and worker: two suites on one database cannot collide
  const schema = `${base}_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const url = process.env.TEST_DB_URL as string;
  const admin = new DataSource({ type: 'postgres', url });
  await admin.initialize();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await admin.query(`CREATE SCHEMA "${schema}"`);
  await admin.destroy();
  const ds = new DataSource({
    type: 'postgres',
    url,
    schema,
    // public stays on the path so an extension installed there (uuid-ossp)
    // is still found
    extra: { options: `-c search_path=${schema},public` },
    ...extra,
  } as DataSourceOptions);
  await ds.initialize();
  schemas.set(ds, schema);
  return ds;
}

export function scratchSchemaOf(ds: DataSource): string | undefined {
  return schemas.get(ds);
}

export async function dropScratchDb(ds: DataSource, _base?: string): Promise<void> {
  const schema = schemas.get(ds);
  if (schema) await ds.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await ds.destroy();
}
