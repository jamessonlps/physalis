import { createCoreFixture, createImportJob, createImportNote, grantAgentSession, openTestDb, waitFor, type CoreFixture, type TestDb } from '@physalis/testing';
import { importNotes, items } from '@physalis/db';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openCore, type OpenedCore } from '../../../create-core.ts';
import { openJobBindings, type JobBindings } from '../../../composition/job-bindings.ts';
import { deadLetterName } from '../../../queue/index.ts';
import type { JobLog } from '../../../queue/index.ts';
import { IMPORT_RETRY, QUEUES } from '../../../queue/index.ts';
import { openQueueRuntime, type QueueRuntime } from '../../../queue/index.ts';

let testDb: TestDb;
let bindings: JobBindings;
let opened: OpenedCore;
let fx: CoreFixture;
const running: QueueRuntime[] = [];
const key = () => `retry-${randomUUID()}`;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  bindings = openJobBindings(testDb.connectionString);
  opened = openCore(testDb.connectionString, { max: 10 });
});

afterAll(async () => {
  await opened.close();
  await bindings.close();
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for the retry in the worker');
});

afterEach(async () => {
  while (running.length > 0) await running.pop()?.stop({ timeoutMs: 5000 });
});

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

const onlyRetry = (entry: { readonly queue: string }) => entry.queue === IMPORT_RETRY.name;

function start(log: JobLog): QueueRuntime {
  const runtime = openQueueRuntime(testDb.connectionString, {
    queues: QUEUES,
    handlers: bindings.handlers.filter(onlyRetry),
    ticks: bindings.ticks.filter(onlyRetry),
    pollingIntervalSeconds: 0.5,
    log,
  });
  running.push(runtime);
  return runtime;
}

describe('[core:import-job-in-runtime] the import-retry job through the real runtime', () => {
  it('[core:import-job-in-runtime] the queue is in the registry, installed with the dead letter, and has no tick', async () => {
    expect(QUEUES.map((queue) => queue.name)).toContain('import-retry');
    expect(bindings.handlers.map((handler) => handler.queue)).toContain('import-retry');
    expect(bindings.ticks.map((tick) => tick.queue)).not.toContain('import-retry');
    const installed = await testDb.pool.query<{ name: string }>(`SELECT name FROM pgboss.queue WHERE name = ANY($1) ORDER BY name`, [['import-retry', deadLetterName('import-retry')]]);
    expect(installed.rows.map((row) => row.name)).toEqual(['import-retry', 'import-retry.dead']);
  });

  it('[core:import-job-in-runtime] the route enqueues with the worker stopped; on starting, the handler imports the note and the screen starts seeing it as imported', async () => {
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const current = await createImportJob(testDb.db, { workspaceId: fx.workspaceId, sessionId: agent.sessionId, agentActorId: fx.agentActorId, vault: 'Vault' });
    const note = await createImportNote(testDb.db, {
      workspaceId: fx.workspaceId,
      importJobId: current.id,
      vaultPath: 'Folder/Note.md',
      title: 'Note',
      errorCode: 'quota_exhausted',
      rawContent: '# Text',
      spaceId: fx.spaceId,
    });

    const request = await opened.core.requestImportRetry(fx.ctx, { importId: current.id }, key());
    expect(request.response.queued).toBe(1);
    expect((await testDb.pool.query(`SELECT 1 FROM pgboss.job WHERE name = 'import-retry' AND state = 'created' AND data->>'workspaceId' = $1`, [fx.workspaceId])).rowCount).toBe(1);
    expect((await testDb.db.select().from(importNotes).where(eq(importNotes.id, note.id)))[0]).toMatchObject({ status: 'failed', attempts: 0 });

    const log = collectingLog();
    await start(log).start();
    await waitFor(async () => (await testDb.db.select().from(importNotes).where(eq(importNotes.id, note.id)))[0]?.status === 'imported', { timeoutMs: 20_000, description: 'the handler to import the note' });

    const [row] = await testDb.db.select().from(importNotes).where(eq(importNotes.id, note.id));
    expect(row).toMatchObject({ attempts: 1, errorCode: null, rawContent: null });
    expect(await testDb.db.select({ source: items.source, path: items.sourceExternalId }).from(items).where(eq(items.id, row?.targetItemId ?? ''))).toEqual([{ source: 'obsidian', path: 'Folder/Note.md' }]);
    const { job } = await opened.core.getLatestImport(fx.ctx);
    expect(job?.notes[0]).toMatchObject({ status: 'imported', attempts: 1 });
    expect(log.lines.filter((line) => line['level'] !== 'info')).toEqual([]);
    expect(JSON.stringify(log.lines)).not.toContain('Text');
    expect(JSON.stringify(log.lines)).not.toContain('Note.md');
  }, 60_000);
});
