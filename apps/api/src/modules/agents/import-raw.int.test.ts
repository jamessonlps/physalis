import { BeginImportToolOutput, ChangeEvent, ImportRetryPayload, RecordImportNoteToolOutput } from '@physalis/contracts';
import { createCore, retryImportNotes, type ApiCore } from '@physalis/core';
import { buildWorld, newAgentGrant, openPersonSession, openTestDb, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../app.ts';
import { listen, type RunningServer } from '../../platform/server.ts';
import { createEventHub, manualTimer, sseReader } from '../../../test-kit/events-kit.ts';
import { memoryLogger, movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';
import { connectClient, recordingJobQueue, structured, jsonOf, type ToolReply } from '../../../test-kit/mcp-kit.ts';
import { installTracing } from '../../../test-kit/tracing.ts';

const clock = movableClock(new Date());
const tracing = installTracing();
const logs = memoryLogger();
const queue = recordingJobQueue();
const SENTINEL = `raw-${randomUUID()}`;
const RAW = `# Large Note\n\n${SENTINEL} ${'filler text '.repeat(20)}`;

let testDb: TestDb;
let core: ApiCore;
let server: RunningServer;
let hub: ReturnType<typeof createEventHub>;
let world: World;
let token: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db, { jobQueue: queue });
  hub = createEventHub({ core, clock, logger: logs.logger }, { timer: manualTimer() });
  const app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 1000, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger: logs.logger,
    events: hub,
  });
  server = await listen(app, { port: 0, host: '127.0.0.1' });
  world = await buildWorld(testDb);
  token = (await openPersonSession(testDb.db, world.fx.ctx)).token;
});

afterAll(async () => {
  await hub.close();
  await server.close();
  await testDb.dispose();
  await tracing.dispose();
});

const url = (path: string) => `http://127.0.0.1:${String(server.port)}${path}`;
const bearer = () => ({ Authorization: `Bearer ${token}` });
const key = () => `raw-${randomUUID()}`;
const RawRow = z.object({ raw: z.string().nullable(), status: z.string() });

async function rawOf(noteId: string) {
  return RawRow.parse((await testDb.pool.query('select raw_content as raw, status from import_notes where id = $1', [noteId])).rows[0]);
}

describe('[api:import-raw-content-never-leaves] the raw note content stays only in the database until the note enters', () => {
  it('[api:import-raw-content-never-leaves] neither API, nor MCP, nor stream, nor log, nor span; and it disappears from the database when the note enters', async () => {
    const seen: string[] = [];
    const reply = (tool: ToolReply) => {
      seen.push(jsonOf(tool));
      return tool;
    };
    const events = await fetch(url('/events'), { headers: bearer() });
    expect(events.status).toBe(200);
    const stream = sseReader(events);
    expect(await stream.next()).toEqual({ event: 'ready', data: { v: 1 } });

    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(url('/mcp'), grant.token);
    let noteId: string;
    let importId: string;
    try {
      importId = structured(reply(await mcp.call('begin_import', { vault: 'Vault', total: 1, idempotencyKey: key() })), BeginImportToolOutput).importId;
      const failed = structured(
        reply(
          await mcp.call('record_import_note', {
            importId,
            path: 'Folder/Large Note.md',
            title: 'Large Note',
            kind: 'doc',
            status: 'failed',
            errorCode: 'doc_too_large',
            rawContent: RAW,
            location: { kind: 'space', id: world.space },
            idempotencyKey: key(),
          }),
        ),
        RecordImportNoteToolOutput,
      );
      noteId = failed.noteId;
      reply(await mcp.call('finish_import', { importId, idempotencyKey: key() }));
    } finally {
      await mcp.close();
    }
    expect(await rawOf(noteId)).toEqual({ raw: RAW, status: 'failed' });

    const base = `/workspaces/${world.fx.workspaceId}`;
    const read = async (path: string, init: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: string } = {}) => {
      const response = await fetch(url(path), { method: init.method ?? 'GET', headers: { ...bearer(), ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }) });
      const body = await response.text();
      seen.push(body);
      return { status: response.status, body };
    };
    expect((await read(`${base}/imports/latest`)).status).toBe(200);
    const post = (path: string) => read(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), Origin: ORIGIN }, body: '{}' });
    expect((await post(`${base}/import-notes/${noteId}/retry`)).status).toBeLessThan(300);
    expect((await post(`${base}/imports/${importId}/retry-failed`)).status).toBeLessThan(500);

    const job = queue.jobs.find((found) => found.queue === 'import-retry');
    if (job === undefined) throw new Error('the retry should have enqueued the import-retry');
    const run = await retryImportNotes(testDb.db, ImportRetryPayload.parse(job.payload), clock.now());
    expect(run.imported).toBe(1);
    expect(await rawOf(noteId)).toEqual({ raw: null, status: 'imported' });
    const anywhere = await testDb.pool.query('select count(*)::int as count from import_notes where raw_content like $1', [`%${SENTINEL}%`]);
    expect(anywhere.rows).toEqual([{ count: 0 }]);
    expect((await read(`${base}/imports/latest`)).status).toBe(200);

    const doc = z.object({ ref: z.string() }).parse((await testDb.pool.query("select i.ref from import_notes n join items i on i.id = n.target_item_id where n.id = $1", [noteId])).rows[0]);
    const reader = await connectClient(url('/mcp'), grant.token);
    try {
      expect(reply(await reader.call('get_item', { ref: doc.ref })).isError).not.toBe(true);
    } finally {
      await reader.close();
    }

    const activityIds = (await testDb.pool.query('select a.id from activity a join import_notes n on n.target_item_id = a.item_id where n.id = $1', [noteId])).rows.map((row) => z.object({ id: z.string() }).parse(row).id);
    expect(activityIds.length).toBeGreaterThan(0);
    const changes: ChangeEvent[] = [];
    const drain = async () => {
      for (let item = await stream.next(); item !== null; item = await stream.next()) {
        expect(JSON.stringify(item), 'a board from the stream carried the raw content').not.toContain(SENTINEL);
        if ('comment' in item) continue;
        const change = z.object({ event: z.literal('change'), data: ChangeEvent }).parse(item).data;
        changes.push(change);
        if (change.kind === 'activity' && activityIds.includes(change.id)) return;
      }
      throw new Error('the stream ended before the doc activity notice');
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('the doc activity notice did not reach the stream'));
      }, 15_000);
    });
    try {
      await Promise.race([drain(), timeout]);
    } finally {
      clearTimeout(timer);
    }
    expect(changes.length).toBeGreaterThan(0);
    expect(stream.text()).toContain('event: change');
    seen.push(stream.text());
    await stream.cancel();

    for (const text of seen) expect(text).not.toContain(SENTINEL);
    expect(logs.lines.join('\n')).not.toContain(SENTINEL);
    const spans = tracing.spans();
    expect(spans.length).toBeGreaterThan(0);
    for (const span of spans) expect(tracing.exported(span)).not.toContain(SENTINEL);
  });
});
