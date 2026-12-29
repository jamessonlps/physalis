import { readDatabaseUrl } from '@physalis/db';
import { createLogger } from '@physalis/telemetry';
import { PgBoss } from 'pg-boss';
import { toPersistenceError } from '../shared/persistence/index.ts';
import { bossErrorListener } from './boss-errors.ts';
import { deadLetterCreateOptions, deadLetterName, QUEUE_SCHEMA, queueCreateOptions } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import type { JobLog } from './handler.ts';
import { QUEUES } from './registry.ts';

export async function installQueueSchema(
  connectionString: string,
  queues: readonly QueueDefinition[] = QUEUES,
  log: JobLog = createLogger(),
): Promise<void> {
  try {
    const boss = new PgBoss({
      connectionString,
      schema: QUEUE_SCHEMA,
      max: 1,
      supervise: false,
      schedule: false,
      registerInstance: false,
      openTelemetry: { enabled: false },
    });
    boss.on('error', bossErrorListener(log));
    try {
      await boss.start();
      for (const definition of queues) {
        await boss.createQueue(deadLetterName(definition.name), deadLetterCreateOptions());
        await boss.createQueue(definition.name, queueCreateOptions(definition));
      }
    } finally {
      await boss.stop({ graceful: false, close: true });
    }
  } catch (error) {
    throw toPersistenceError(error);
  }
}

export async function runInstallQueueCommand(env: Readonly<Record<string, string | undefined>>): Promise<void> {
  await installQueueSchema(readDatabaseUrl(env));
}
