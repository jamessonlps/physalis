import type { JobPayloadBase } from '@physalis/contracts';
import { currentTraceContext } from '@physalis/telemetry';
import { sql } from 'drizzle-orm';
import { fromDrizzle } from 'pg-boss';
import type { PgBoss } from 'pg-boss';
import type { QueueDefinition } from './definition.ts';
import type { Transaction } from '../shared/persistence/transaction.ts';

export interface EnqueueOptions {
  readonly singletonKey?: string;
  readonly startAfter?: number;
}

export interface JobQueue {
  enqueueInTransaction: <P extends JobPayloadBase>(
    tx: Transaction,
    queue: QueueDefinition<P>,
    payload: P,
    options?: EnqueueOptions,
  ) => Promise<string | null>;
}

function withProducerTrace<P extends JobPayloadBase>(payload: P): P {
  if (payload.traceId !== undefined || payload.spanId !== undefined) return payload;
  const active = currentTraceContext();
  return active === undefined ? payload : { ...payload, traceId: active.traceId, spanId: active.spanId };
}

export function createJobQueue(boss: PgBoss): JobQueue {
  return {
    enqueueInTransaction: (tx, queue, payload, options = {}) =>
      boss.send(queue.name, queue.payload.parse(withProducerTrace(payload)), { ...options, db: fromDrizzle(tx, sql) }),
  };
}

export type JobQueueSource = () => Promise<JobQueue>;
