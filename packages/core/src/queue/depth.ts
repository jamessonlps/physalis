import type { Db } from 'pg-boss';
import { z } from 'zod';
import { deadLetterName, QUEUE_SCHEMA } from './definition.ts';

export const QUEUE_DEPTH_STATES = ['created', 'retry', 'active', 'dead'] as const;
export type QueueDepthState = (typeof QUEUE_DEPTH_STATES)[number];

export interface QueueDepth {
  readonly queue: string;
  readonly state: QueueDepthState;
  readonly count: number;
}

export const DEPTH_TIMEOUT_MS = 5000;

const Row = z.object({ name: z.string(), state: z.string(), jobs: z.number() });

export async function queueDepths(db: Db, queues: readonly string[], options: { readonly timeoutMs?: number } = {}): Promise<QueueDepth[]> {
  const names = queues.flatMap((queue) => [queue, deadLetterName(queue)]);
  const query = `SELECT name, state::text AS state, count(*)::int AS jobs
       FROM ${QUEUE_SCHEMA}.job
      WHERE name = ANY($1::text[]) AND state NOT IN ('completed', 'cancelled')
      GROUP BY name, state`;
  const transaction = await db.beginTransaction?.();
  let rows: unknown[];
  try {
    await transaction?.db.executeSql(`SET LOCAL statement_timeout = ${String(Math.trunc(options.timeoutMs ?? DEPTH_TIMEOUT_MS))}`);
    ({ rows } = await (transaction?.db ?? db).executeSql(query, [names]));
    await transaction?.commit();
  } catch (error) {
    await transaction?.rollback();
    throw error;
  }
  const counted = new Map<string, number>();
  for (const row of rows.map((candidate) => Row.parse(candidate))) {
    const dead = row.name.endsWith('.dead');
    const key = dead ? `${row.name.slice(0, -'.dead'.length)}\u0000dead` : `${row.name}\u0000${row.state}`;
    counted.set(key, (counted.get(key) ?? 0) + row.jobs);
  }
  return queues.flatMap((queue) => QUEUE_DEPTH_STATES.map((state) => ({ queue, state, count: counted.get(`${queue}\u0000${state}`) ?? 0 })));
}
