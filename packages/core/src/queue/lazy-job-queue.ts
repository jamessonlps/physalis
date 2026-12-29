import { createLogger } from '@physalis/telemetry';
import { PgBoss } from 'pg-boss';
import { bossErrorListener } from './boss-errors.ts';
import { QUEUE_SCHEMA } from './definition.ts';
import { createJobQueue, type JobQueue, type JobQueueSource } from './job-queue.ts';

const PRODUCER_POOL_SIZE = 2;

export function lazyJobQueue(databaseUrl: string): { readonly source: JobQueueSource; readonly close: () => Promise<void> } {
  let boss: PgBoss | undefined;
  let opening: Promise<JobQueue> | undefined;
  const open = async (): Promise<JobQueue> => {
    const created = new PgBoss({
      connectionString: databaseUrl,
      schema: QUEUE_SCHEMA,
      max: PRODUCER_POOL_SIZE,
      supervise: false,
      schedule: false,
      migrate: false,
      createSchema: false,
      registerInstance: false,
      openTelemetry: { enabled: false },
    });
    created.on('error', bossErrorListener(createLogger()));
    try {
      await created.start();
    } catch (error) {
      opening = undefined;
      await created.stop({ graceful: false, close: true });
      throw error;
    }
    boss = created;
    return createJobQueue(created);
  };
  return {
    source: () => (opening ??= open()),
    close: async () => {
      await boss?.stop({ graceful: false, close: true });
      boss = undefined;
      opening = undefined;
    },
  };
}
