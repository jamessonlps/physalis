import { createLogger } from '@physalis/telemetry';
import { PgBoss } from 'pg-boss';
import { bossErrorListener } from './boss-errors.ts';
import { summarizeDeadLetters } from './dead-letter.ts';
import { queueDepths } from './depth.ts';
import type { QueueDepth } from './depth.ts';
import type { DeadLetterSummary } from './dead-letter.ts';
import { deadLetterName, QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import type { JobHandler, JobLog } from './handler.ts';
import { errorTypeOf } from '../shared/persistence/index.ts';
import { QUEUES } from './registry.ts';
import { runJob } from './run-job.ts';
import type { QueueTick } from './tick.ts';

export class QueueRuntimeError extends Error {
  override readonly name = 'QueueRuntimeError';
  readonly code: 'not_ready' | 'missing_queue' | 'already_started' | 'not_started';

  constructor(code: QueueRuntimeError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export interface QueueRuntimeOptions {
  readonly queues?: readonly QueueDefinition[];
  readonly handlers?: readonly JobHandler[];
  readonly ticks?: readonly QueueTick[];
  readonly tickEverySeconds?: number;
  readonly now?: () => Date;
  readonly superviseIntervalSeconds?: number;
  readonly pollingIntervalSeconds?: number;
  readonly log?: JobLog;
}

export interface QueueRuntime {
  readonly start: () => Promise<void>;
  readonly stop: (options?: { readonly timeoutMs?: number }) => Promise<void>;
  readonly health: () => Promise<boolean>;
  readonly deadLetterSummary: () => Promise<readonly DeadLetterSummary[]>;
  readonly depth: () => Promise<readonly QueueDepth[]>;
}

const DEFAULT_STOP_TIMEOUT_MS = 20_000;
const POOL_SIZE = 11;

export function openQueueRuntime(connectionString: string, options: QueueRuntimeOptions = {}): QueueRuntime {
  const queues = options.queues ?? QUEUES;
  const handlers = options.handlers ?? [];
  const ticks = options.ticks ?? [];
  const now = options.now ?? (() => new Date());
  const log = options.log ?? createLogger();
  const superviseIntervalSeconds = options.superviseIntervalSeconds ?? 60;
  const boss = new PgBoss({
    connectionString,
    schema: QUEUE_SCHEMA,
    max: POOL_SIZE,
    supervise: true,
    superviseIntervalSeconds,
    monitorIntervalSeconds: superviseIntervalSeconds,
    schedule: false,
    migrate: false,
    createSchema: false,
    registerInstance: false,
    openTelemetry: { enabled: false },
  });
  boss.on('error', bossErrorListener(log));
  let state: 'idle' | 'started' | 'stopped' = 'idle';
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let rounds: Promise<void> = Promise.resolve();

  async function round(tick: QueueTick): Promise<void> {
    try {
      for (const payload of await tick.payloads(now())) {
        await boss.send(tick.queue, payload, { singletonKey: payload.workspaceId });
      }
    } catch (error) {
      log.warn({ job_queue: tick.queue, error_type: errorTypeOf(error) }, 'tick round failed');
    }
  }

  function enqueueRound(tick: QueueTick): Promise<void> {
    rounds = rounds.then(() => round(tick));
    return rounds;
  }

  function schedule(tick: QueueTick): void {
    if (state !== 'started') return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      void enqueueRound(tick).then(() => {
        schedule(tick);
      });
    }, (options.tickEverySeconds ?? tick.everySeconds) * 1000);
    timers.add(timer);
  }

  async function missingQueues(): Promise<string[]> {
    const required = new Set([...queues.flatMap((queue) => [queue.name, deadLetterName(queue.name)]), ...handlers.map((handler) => handler.queue)]);
    const missing: string[] = [];
    for (const name of required) {
      if ((await boss.getQueue(name)) === null) missing.push(name);
    }
    return missing;
  }

  async function logDeadLetters(): Promise<void> {
    for (const summary of await summarizeDeadLetters(boss.getDb(), queues.map((queue) => queue.name))) {
      if (summary.count > 0) {
        log.warn({ job_queue: summary.queue, dead_count: summary.count, oldest_age_seconds: summary.oldestAgeSeconds }, 'jobs in the dead letter');
      }
    }
  }

  async function begin(): Promise<void> {
    await boss.start();
    const missing = await missingQueues();
    if (missing.length > 0) {
      throw new QueueRuntimeError('missing_queue', `queue not installed: ${missing.join(', ')}; run the migration step (pnpm run db:migrate)`);
    }
    for (const handler of handlers) {
      await boss.work(
        handler.queue,
        { localConcurrency: 1, batchSize: 1, includeMetadata: true, perJobResults: true, pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 },
        async (jobs) => Promise.all(jobs.map((job) => runJob(handler, job, log))),
      );
    }
    await logDeadLetters();
  }

  return {
    start: async () => {
      if (state !== 'idle') throw new QueueRuntimeError('already_started', 'the queue runtime starts only once');
      try {
        await begin();
      } catch (error) {
        await boss.stop({ graceful: false, close: true });
        state = 'stopped';
        throw error instanceof QueueRuntimeError
          ? error
          : new QueueRuntimeError('not_ready', 'the queue is not ready: the database does not respond or the queue schema is not installed (run the migration step, pnpm run db:migrate)');
      }
      state = 'started';
      for (const tick of ticks) await enqueueRound(tick);
      for (const tick of ticks) schedule(tick);
    },
    stop: async (stopOptions = {}) => {
      if (state !== 'started') return;
      state = 'stopped';
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      await rounds;
      await boss.stop({ graceful: true, close: true, timeout: stopOptions.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS });
    },
    health: async () => {
      if (state !== 'started') return false;
      try {
        await boss.getDb().executeSql('SELECT 1');
        return true;
      } catch {
        return false;
      }
    },
    deadLetterSummary: async () => {
      if (state !== 'started') throw new QueueRuntimeError('not_started', 'the queue runtime has not started yet');
      return summarizeDeadLetters(boss.getDb(), queues.map((queue) => queue.name));
    },
    depth: async () => {
      if (state !== 'started') throw new QueueRuntimeError('not_started', 'the queue runtime has not started yet');
      return queueDepths(boss.getDb(), queues.map((queue) => queue.name));
    },
  };
}
