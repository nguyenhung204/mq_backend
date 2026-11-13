import { DataSource, DataSourceOptions } from 'typeorm';

/**
 * DB-gated specs share one throwaway database (TEST_DB_URL) and jest runs spec
 * files in parallel, so each spec works in its own schema: dropped and
 * recreated here, selected through search_path, dropped again by the caller.
 */
export async function openScratchDb(
  schema: string,
  extra: Partial<DataSourceOptions> = {},
): Promise<DataSource> {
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
    extra: { options: `-c search_path=${schema}` },
    ...extra,
  } as DataSourceOptions);
  await ds.initialize();
  return ds;
}

export async function dropScratchDb(ds: DataSource, schema: string): Promise<void> {
  await ds.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await ds.destroy();
}
