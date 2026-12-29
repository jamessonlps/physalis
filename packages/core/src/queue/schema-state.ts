import { createRequire } from 'node:module';
import { Pool } from 'pg';
import { z } from 'zod';
import { toPersistenceError } from '../shared/persistence/index.ts';
import { QUEUE_SCHEMA } from './definition.ts';

const PgBossManifest = z.object({ pgboss: z.object({ schema: z.number().int().positive() }) });

export function requiredQueueSchemaVersion(): number {
  const manifest: unknown = createRequire(import.meta.url)('pg-boss/package.json');
  return PgBossManifest.parse(manifest).pgboss.schema;
}

export interface QueueSchemaState {
  readonly installed: number | null;
  readonly required: number;
}

export async function readQueueSchemaState(connectionString: string): Promise<QueueSchemaState> {
  const pool = new Pool({ connectionString, max: 1 });
  try {
    const required = requiredQueueSchemaVersion();
    const present = await pool.query<{ found: boolean }>(`SELECT to_regclass('${QUEUE_SCHEMA}.version') IS NOT NULL AS found`);
    if (!present.rows.some((row) => row.found)) return { installed: null, required };
    const result = await pool.query<{ version: number | null }>(`SELECT max(version)::int AS version FROM ${QUEUE_SCHEMA}.version`);
    return { installed: result.rows.reduce<number | null>((_, row) => row.version, null), required };
  } catch (error) {
    throw toPersistenceError(error);
  } finally {
    await pool.end();
  }
}

export function queueSchemaIsBehind(state: QueueSchemaState): boolean {
  return state.installed !== null && state.installed < state.required;
}
