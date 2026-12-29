import { ItemJobPayload, JOB_PAYLOAD_VERSION, WorkspaceId } from '@physalis/contracts';
import { createConnection, migrate } from '@physalis/db';
import { closedPortEndpoint, openTestDb, waitFor, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createJobQueue } from './job-queue.ts';
import { PersistenceError } from '../shared/persistence/index.ts';
import { DEAD_LETTER_RETENTION_SECONDS, deadLetterName, QUEUE_DEFAULTS, QUEUE_SCHEMA } from './definition.ts';
import type { QueueDefinition } from './definition.ts';
import { createJobHandler } from './handler.ts';
import type { JobLog } from './handler.ts';
import { installQueueSchema, runInstallQueueCommand } from './install.ts';
import { openQueueRuntime } from './runtime.ts';

let testDb: TestDb;
let emptyDb: TestDb;
let producer: PgBoss;

beforeAll(async () => {
  testDb = await openTestDb();
  emptyDb = await openTestDb({ template: 'template0' });
  producer = new PgBoss({ connectionString: testDb.connectionString, schema: QUEUE_SCHEMA, migrate: false, supervise: false, schedule: false, registerInstance: false, max: 2 });
  producer.on('error', () => undefined);
  await producer.start();
});

afterAll(async () => {
  await producer.stop({ graceful: false, close: true });
  await emptyDb.dispose();
  await testDb.dispose();
});

function definition(prefix: string, options: QueueDefinition['options'] = {}): QueueDefinition<ItemJobPayload> {
  return { name: `${prefix}-${randomUUID()}`, payload: ItemJobPayload, options };
}

function collectingLog(): JobLog & { readonly lines: string[] } {
  const lines: string[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push(JSON.stringify({ level, message, ...fields }));
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

interface QueueRow {
  readonly name: string;
  readonly dead_letter: string | null;
  readonly retention_seconds: number;
  readonly retry_limit: number;
  readonly retry_delay: number;
  readonly retry_backoff: boolean;
  readonly retry_delay_max: number | null;
  readonly expire_seconds: number;
}

async function queueRows(db: TestDb, names: readonly string[]): Promise<QueueRow[]> {
  const result = await db.pool.query<QueueRow>(`SELECT * FROM ${QUEUE_SCHEMA}.queue WHERE name = ANY($1) ORDER BY name`, [names]);
  return result.rows;
}

async function queueSchemaName(db: TestDb): Promise<string | null> {
  const result = await db.pool.query<{ found: string | null }>(`SELECT to_regnamespace('${QUEUE_SCHEMA}')::text AS found`);
  return result.rows[0]?.found ?? null;
}

describe('[core:queue-install-record] schema, queue and dead letter installer', () => {
  it('[core:queue-install-record] creates the schema, the queues and the dead letter of each definition, and repeating changes nothing', async () => {
    const first = definition('proof-installs');
    const second = definition('proof-installs', { retryLimit: 1, retryDelay: 1, expireInSeconds: 60 });
    const names = [first.name, deadLetterName(first.name), second.name, deadLetterName(second.name)];
    expect(await queueSchemaName(emptyDb)).toBeNull();

    await installQueueSchema(emptyDb.connectionString, [first, second]);

    expect(await queueSchemaName(emptyDb)).toBe(QUEUE_SCHEMA);
    const rows = await queueRows(emptyDb, names);
    expect(rows.map((row) => row.name)).toEqual([...names].sort());
    const byName = new Map(rows.map((row) => [row.name, row]));
    expect(byName.get(first.name)).toMatchObject({
      dead_letter: deadLetterName(first.name),
      retry_limit: QUEUE_DEFAULTS.retryLimit,
      retry_delay: QUEUE_DEFAULTS.retryDelay,
      retry_backoff: true,
      retry_delay_max: QUEUE_DEFAULTS.retryDelayMax,
      expire_seconds: QUEUE_DEFAULTS.expireInSeconds,
    });
    expect(byName.get(second.name)).toMatchObject({ dead_letter: deadLetterName(second.name), retry_limit: 1, retry_delay: 1, expire_seconds: 60, retry_backoff: true });
    expect(byName.get(deadLetterName(first.name))).toMatchObject({ dead_letter: null, retention_seconds: DEAD_LETTER_RETENTION_SECONDS });
    const version = (await emptyDb.pool.query<{ version: number }>(`SELECT version FROM ${QUEUE_SCHEMA}.version`)).rows;

    await installQueueSchema(emptyDb.connectionString, [first, second]);

    expect(await queueRows(emptyDb, names)).toEqual(rows);
    expect((await emptyDb.pool.query<{ version: number }>(`SELECT version FROM ${QUEUE_SCHEMA}.version`)).rows).toEqual(version);
  });

  it('[core:queue-install-record] with the runtime stopped, enqueueInTransaction writes the job as created and a runtime started later consumes it', async () => {
    const queue = definition('proof-stopped', { retryDelay: 1 });
    await installQueueSchema(testDb.connectionString, [queue]);
    const jobs = createJobQueue(producer);
    const payload: ItemJobPayload = { version: JOB_PAYLOAD_VERSION, workspaceId: WorkspaceId.parse(randomUUID()), itemId: randomUUID(), revision: 4 };

    const jobId = await testDb.db.transaction(async (tx) => jobs.enqueueInTransaction(tx, queue, payload));

    const waiting = await testDb.pool.query(`SELECT state, data FROM ${QUEUE_SCHEMA}.job WHERE name = $1`, [queue.name]);
    expect(waiting.rows).toEqual([{ state: 'created', data: payload }]);
    const received: ItemJobPayload[] = [];
    const runtime = openQueueRuntime(testDb.connectionString, {
      queues: [queue],
      handlers: [
        createJobHandler(queue, {
          handle: async (item) => {
            received.push(item);
            await Promise.resolve();
          },
        }),
      ],
      log: collectingLog(),
    });
    await runtime.start();
    try {
      await waitFor(
        async () => (await testDb.pool.query(`SELECT 1 FROM ${QUEUE_SCHEMA}.job WHERE id = $1 AND state = 'completed'`, [jobId])).rowCount === 1,
        { timeoutMs: 20_000, description: 'the runtime consumes the queued job with it stopped' },
      );
    } finally {
      await runtime.stop({ timeoutMs: 5000 });
    }

    expect(received).toEqual([payload]);
  });
});

describe('[core:queue-error-no-secret] installer failure', () => {
  const PASSWORD = `password-${randomBytes(9).toString('hex')}`;

  it('[core:queue-error-no-secret] an unreachable database rejects with PersistenceError, and neither the message, nor the stack, nor the serialization carry the password', async () => {
    const port = new URL(await closedPortEndpoint()).port;
    const log = collectingLog();

    const failure = installQueueSchema(`postgres://physalis:${PASSWORD}@127.0.0.1:${port}/physalis`, [], log);

    await expect(failure).rejects.toBeInstanceOf(PersistenceError);
    const error = await failure.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PersistenceError);
    for (const text of [String(error), error instanceof Error ? (error.stack ?? '') : '', JSON.stringify(error), ...log.lines]) {
      expect(text).not.toContain(PASSWORD);
    }
  });

  it('[core:queue-error-no-secret] a database that does not exist on the server comes out with only the SQLSTATE', async () => {
    const url = new URL(testDb.connectionString);
    url.pathname = `/nonexistent_${randomBytes(6).toString('hex')}`;

    const error = await installQueueSchema(url.toString(), []).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error instanceof PersistenceError ? error.code : undefined).toBe('3D000');
    expect(String(error)).not.toContain(url.password);
  });
});

describe('[core:install-queue-command] runInstallQueueCommand', () => {
  it('[core:install-queue-command] with the DATABASE_URL of an already migrated database, creates the queue schema', async () => {
    const database = await openTestDb({ template: 'template0' });
    try {
      const connection = createConnection(database.connectionString, { max: 1 });
      try {
        await migrate(connection);
      } finally {
        await connection.close();
      }
      expect(await queueSchemaName(database)).toBeNull();

      await runInstallQueueCommand({ DATABASE_URL: database.connectionString });

      expect(await queueSchemaName(database)).toBe(QUEUE_SCHEMA);
      expect((await database.pool.query<{ total: number }>(`SELECT count(*)::int AS total FROM ${QUEUE_SCHEMA}.version`)).rows[0]?.total).toBe(1);
    } finally {
      await database.dispose();
    }
  });

  it('[core:install-queue-command] without the variable, fails saying only its name', async () => {
    const failure = runInstallQueueCommand({});

    await expect(failure).rejects.toThrow('DATABASE_URL');
    await expect(failure).rejects.not.toThrow(/postgres:\/\//);
  });
});
