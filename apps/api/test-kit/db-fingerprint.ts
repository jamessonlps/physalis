import { z } from 'zod';

export interface SqlClient {
  query(text: string): Promise<{ rows: unknown[] }>;
}

const TableRow = z.object({ schema: z.string(), name: z.string() });
const HashRow = z.object({ hash: z.string() });

const READ_TOUCHED_COLUMNS = ['last_used_at'] as const;

export async function databaseFingerprint(client: SqlClient): Promise<Record<string, string>> {
  const tables = z.array(TableRow).parse(
    (
      await client.query(
        `select table_schema as schema, table_name as name from information_schema.tables
         where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')
         order by 1, 2`,
      )
    ).rows,
  );
  const fingerprint: Record<string, string> = {};
  const dropped = READ_TOUCHED_COLUMNS.map((column) => ` - '${column}'`).join('');
  for (const table of tables) {
    const qualified = `"${table.schema}"."${table.name}"`;
    const row = `(to_jsonb(t)${dropped})::text`;
    const [result] = z
      .array(HashRow)
      .parse((await client.query(`select md5(coalesce(string_agg(${row}, '|' order by ${row}), '')) as hash from ${qualified} t`)).rows);
    fingerprint[`${table.schema}.${table.name}`] = result?.hash ?? '';
  }
  return fingerprint;
}
