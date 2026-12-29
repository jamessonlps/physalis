import type { Db } from 'pg-boss';
import { z } from 'zod';
import { deadLetterName, QUEUE_SCHEMA } from './definition.ts';

export interface DeadLetterSummary {
  readonly queue: string;
  readonly count: number;
  readonly oldestAgeSeconds: number | null;
}

const Row = z.object({ dead: z.number(), age: z.number().nullable() });

export async function summarizeDeadLetters(db: Db, queues: readonly string[]): Promise<DeadLetterSummary[]> {
  const summaries: DeadLetterSummary[] = [];
  for (const queue of queues) {
    const { rows } = await db.executeSql(
      `SELECT count(*)::int AS dead, EXTRACT(EPOCH FROM (now() - min(created_on)))::float8 AS age
         FROM ${QUEUE_SCHEMA}.job WHERE name = $1 AND state NOT IN ('completed', 'cancelled')`,
      [deadLetterName(queue)],
    );
    const row = Row.parse(rows[0]);
    summaries.push({ queue, count: row.dead, oldestAgeSeconds: row.age });
  }
  return summaries;
}
