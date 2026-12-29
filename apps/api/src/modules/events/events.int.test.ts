import { ChangeEvent, ErrorResponse, TaskOutput } from '@physalis/contracts';
import { createCore, extractLinks, type ApiCore } from '@physalis/core';
import {
  createAgentActor,
  createList,
  createSpace,
  grantAgentSession,
  insertNotificationRow,
  insertReminderRow,
  issueConnection,
  openTestDb,
  type TestDb,
} from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../app.ts';
import { createEventHub } from './hub.ts';
import { listen, type RunningServer } from '../../platform/server.ts';
import { JSON_HEADERS, sessionTokenOf } from '../../../test-kit/contract-kit.ts';
import { manualTimer, sseReader } from '../../../test-kit/events-kit.ts';
import { memoryLogger, movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';

const clock = movableClock(new Date('2026-11-19T15:00:00.000Z'));
const tracing = installTracing();
const logs = memoryLogger();
const timer = manualTimer();

let testDb: TestDb;
let core: ApiCore;
let server: RunningServer;
let hub: ReturnType<typeof createEventHub>;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  hub = createEventHub({ core, clock, logger: logs.logger }, { timer });
  const app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 1000, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger: logs.logger,
    events: hub,
  });
  server = await listen(app, { port: 0, host: '127.0.0.1' });
});

afterAll(async () => {
  await hub.close();
  await server.close();
  await testDb.dispose();
  await tracing.dispose();
});

const url = (path: string) => `http://127.0.0.1:${String(server.port)}${path}`;
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
const password = () => `Password-${randomBytes(18).toString('base64url')}`;

interface Person {
  readonly email: string;
  readonly password: string;
  readonly workspaceId: string;
  readonly actorId: string;
  readonly listId: string;
  readonly ctx: { workspaceId: string; actorId: string };
  token: string;
}

async function signIn(email: string, plainPassword: string): Promise<string> {
  const response = await fetch(url('/auth/login'), { method: 'POST', headers: { ...JSON_HEADERS, Origin: ORIGIN }, body: JSON.stringify({ email, password: plainPassword }) });
  expect(response.status).toBe(200);
  return sessionTokenOf(response);
}

async function newPerson(): Promise<Person> {
  const email = `real-time-${randomUUID()}@example.test`;
  const userPassword = password();
  const account = await core.createAccount({ email, displayName: 'Person live', workspaceName: 'Home live', password: userPassword });
  const space = await createSpace(testDb.db, { workspaceId: account.workspaceId });
  const { list } = await createList(testDb.db, { workspaceId: account.workspaceId, spaceId: space.id });
  return {
    email,
    password: userPassword,
    workspaceId: account.workspaceId,
    actorId: account.actorId,
    listId: list.id,
    ctx: { workspaceId: account.workspaceId, actorId: account.actorId },
    token: await signIn(email, userPassword),
  };
}

async function openEvents(token: string, headers: Record<string, string> = {}) {
  const response = await fetch(url('/events'), { headers: { ...bearer(token), ...headers } });
  expect(response.status).toBe(200);
  const reader = sseReader(response);
  expect(await reader.next()).toEqual({ event: 'ready', data: { v: 1 } });
  return reader;
}

async function createTaskOverHttp(person: Person, title: string): Promise<TaskOutput> {
  const response = await fetch(url(`/workspaces/${person.workspaceId}/tasks`), {
    method: 'POST',
    headers: { ...JSON_HEADERS, ...bearer(person.token), 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ listId: person.listId, title }),
  });
  expect(response.status).toBe(201);
  const created = z.object({ id: z.string() }).parse(await response.json());
  return TaskOutput.parse(await (await fetch(url(`/workspaces/${person.workspaceId}/tasks/${created.id}`), { headers: bearer(person.token) })).json());
}

async function activityIdsFor(itemId: string): Promise<string[]> {
  const result = await testDb.pool.query<{ id: string }>('SELECT id FROM activity WHERE item_id = $1', [itemId]);
  return result.rows.map((row) => row.id);
}

async function nextChange(reader: ReturnType<typeof sseReader>): Promise<ChangeEvent> {
  const item = await reader.next();
  return z.object({ event: z.literal('change'), data: ChangeEvent }).parse(item).data;
}

async function nextChangeOfKind(reader: ReturnType<typeof sseReader>, kind: ChangeEvent['kind']): Promise<ChangeEvent> {
  for (;;) {
    const change = await nextChange(reader);
    if (change.kind === kind) return change;
  }
}

describe('[api:events-end-to-end] the stream with the core and the real database', () => {
  it('[api:events-end-to-end] real login, ready, and creating a task over HTTP brings the change activity with the row id; a write in another workspace does not arrive; Last-Event-ID repeats nothing', async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const reader = await openEvents(person.token);

    await core.createTask(stranger.ctx, { listId: stranger.listId, title: 'From the other workspace' }, randomUUID(), clock.now());
    const task = await createTaskOverHttp(person, 'Task live');

    const change = await nextChange(reader);
    expect(change).toMatchObject({ v: 1, ws: person.workspaceId, kind: 'activity' });
    expect(await activityIdsFor(task.id)).toContain(change.id);
    expect(Object.keys(change).sort()).toEqual(['id', 'kind', 'v', 'ws']);

    const again = await openEvents(person.token, { 'Last-Event-ID': '1' });
    const second = await createTaskOverHttp(person, 'Another task live');
    const next = await nextChange(again);
    expect(await activityIdsFor(second.id)).toContain(next.id);
    expect(next.id).not.toBe(change.id);
    expect((await nextChange(reader)).id).toBe(next.id);
    await reader.cancel();
    await again.cancel();
  });

  it('[api:events-end-to-end] the change notification reaches only the recipient, without the `to` field', async () => {
    const person = await newPerson();
    const agent = await createAgentActor(testDb.db, { workspaceId: person.workspaceId });
    const created = (await core.createTask(person.ctx, { listId: person.listId, title: 'With reminder' }, randomUUID(), clock.now())).response;
    const reminder = await insertReminderRow(testDb.db, { workspaceId: person.workspaceId, itemId: created.id, authorActorId: person.actorId });
    const reader = await openEvents(person.token);

    const forAgent = await insertNotificationRow(testDb.db, { workspaceId: person.workspaceId, recipientActorId: agent.id, itemId: created.id, reminderId: reminder.id });
    const forPerson = await insertNotificationRow(testDb.db, {
      workspaceId: person.workspaceId,
      recipientActorId: person.actorId,
      itemId: created.id,
      reminderId: reminder.id,
      fireAt: new Date(clock.now().getTime() + 60_000),
    });

    expect(await nextChange(reader)).toEqual({ v: 1, ws: person.workspaceId, kind: 'notification', id: forPerson.id });
    expect(forAgent.id).not.toBe(forPerson.id);
    await reader.cancel();
  });

  it('[api:events-end-to-end] a proposed and decided plan notifies the change plan', async () => {
    const person = await newPerson();
    const agent = await createAgentActor(testDb.db, { workspaceId: person.workspaceId });
    const grant = await grantAgentSession(testDb.db, { ctx: person.ctx, agentActorId: agent.id, now: clock.now() });
    const target = (await core.createTask(person.ctx, { listId: person.listId, title: 'For the plan' }, randomUUID(), clock.now())).response;
    const reader = await openEvents(person.token);

    const plan = (await core.proposePlan(grant.ctx, { kind: 'archive', title: 'Archive live', taskIds: [target.id] }, randomUUID(), clock.now())).response;

    const proposed = await nextChangeOfKind(reader, 'plan');
    expect(proposed).toEqual({ v: 1, ws: person.workspaceId, kind: 'plan', id: plan.id });

    await core.approvePlan(person.ctx, plan.id, randomUUID(), new Date(clock.now().getTime() + 60_000));
    const marker = (await core.createTask(person.ctx, { listId: person.listId, title: 'Mark after the decision' }, randomUUID(), clock.now())).response;
    const markerActivityIds = await activityIdsFor(marker.id);
    const between: ChangeEvent[] = [];
    for (;;) {
      const change = await nextChange(reader);
      if (change.kind === 'activity' && markerActivityIds.includes(change.id)) break;
      between.push(change);
    }
    expect(between).toContainEqual({ v: 1, ws: person.workspaceId, kind: 'plan', id: plan.id });
    await reader.cancel();
  });
});

describe('[api:events-agent-refused] only the session of the person opens the stream', () => {
  it('[api:events-agent-refused] the real connection tokens (read-only and with a work period) give 401, by Bearer and by cookie', async () => {
    const person = await newPerson();
    const agent = await createAgentActor(testDb.db, { workspaceId: person.workspaceId });
    const { token: mcpToken } = await issueConnection(core, person.ctx, { name: 'Connection live', scopes: [], places: [{ kind: 'workspace' }] }, clock.now());
    const grant = await grantAgentSession(testDb.db, { ctx: person.ctx, agentActorId: agent.id, now: clock.now() });

    for (const token of [mcpToken, grant.token]) {
      const byBearer = await fetch(url('/events'), { headers: bearer(token) });
      const byCookie = await fetch(url('/events'), { headers: { Cookie: `physalis_session=${token}` } });
      for (const response of [byBearer, byCookie]) {
        expect(response.status).toBe(401);
        expect(ErrorResponse.parse(await response.json()).error.code).toBe('unauthenticated');
      }
    }
    expect(hub.streamCount()).toBe(0);
  });
});

describe('[api:events-session-revoked] the clock round closes the stream of the session that ended', () => {
  it('[api:events-session-revoked] logout (in another tab, with the same session) closes the stream with bye on the next round; the other session keeps going with ping', async () => {
    const person = await newPerson();
    const parallel = await signIn(person.email, person.password);
    const tab = await openEvents(person.token);
    const other = await openEvents(parallel);

    const logout = await fetch(url('/auth/logout'), { method: 'POST', headers: { ...bearer(person.token), Origin: ORIGIN } });
    expect(logout.status).toBe(204);
    expect(hub.streamCount()).toBeGreaterThanOrEqual(2);
    await timer.fire();

    expect(await tab.next()).toEqual({ event: 'bye', data: { v: 1, reason: 'session_ended' } });
    expect(await tab.next()).toBeNull();
    expect(await other.next()).toEqual({ comment: 'ping' });
    await other.cancel();
  });

  it('[api:events-session-revoked] a password change in another session closes the stream of the old session and keeps the one of the session that changed it', async () => {
    const person = await newPerson();
    const parallel = await signIn(person.email, person.password);
    const old = await openEvents(person.token);
    const current = await openEvents(parallel);

    const changed = await fetch(url('/auth/password'), {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...bearer(parallel), Origin: ORIGIN },
      body: JSON.stringify({ currentPassword: person.password, newPassword: password() }),
    });
    expect(changed.status).toBe(200);
    await timer.fire();

    expect(await old.next()).toEqual({ event: 'bye', data: { v: 1, reason: 'session_ended' } });
    expect(await old.next()).toBeNull();
    expect(await current.next()).toEqual({ comment: 'ping' });
    await current.cancel();
  });
});

describe('[api:events-real-server] the real server', () => {
  it('[api:events-real-server] ready and change through fetch; cancelling frees the slot; events.close() followed by server.close() ends without hanging', async () => {
    const person = await newPerson();
    const ownHub = createEventHub({ core, clock, logger: logs.logger }, { timer: manualTimer() });
    const ownApp = createApp({
      core,
      ai: TEST_AI,
      clock,
      config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 1000, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
      logger: logs.logger,
      events: ownHub,
    });
    const own = await listen(ownApp, { port: 0, host: '127.0.0.1' });
    const ownUrl = `http://127.0.0.1:${String(own.port)}/events`;
    const open = async () => {
      const response = await fetch(ownUrl, { headers: bearer(person.token) });
      expect(response.status).toBe(200);
      return sseReader(response);
    };

    const first = await open();
    expect(await first.next()).toEqual({ event: 'ready', data: { v: 1 } });
    const task = await createTaskOverHttp(person, 'On the real server');
    expect(await activityIdsFor(task.id)).toContain((await nextChange(first)).id);

    const readers = [first];
    for (let index = 1; index < 8; index += 1) readers.push(await open());
    expect((await fetch(ownUrl, { headers: bearer(person.token) })).status).toBe(429);
    await readers[7]?.cancel();
    await vi.waitFor(() => {
      expect(ownHub.streamCount()).toBe(7);
    });
    readers.pop();
    readers.push(await open());

    await ownHub.close();
    for (const reader of readers) {
      await expect(reader.all()).resolves.toContainEqual({ event: 'bye', data: { v: 1, reason: 'server_closing' } });
    }
    await own.close();
    expect(ownHub.streamCount()).toBe(0);
  });
});

describe('[api:events-no-content] the stream only carries ids', () => {
  it('[api:events-no-content] a title with a unique marker never appears in the stream bytes, in the log or in the spans', async () => {
    const person = await newPerson();
    const mark = `MARK-UNIQUE-${randomUUID()}`;
    const reader = await openEvents(person.token);
    tracing.reset();

    const task = await createTaskOverHttp(person, mark);
    const edited = await fetch(url(`/workspaces/${person.workspaceId}/tasks/${task.id}`), {
      method: 'PATCH',
      headers: { ...JSON_HEADERS, ...bearer(person.token), 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ expectedRevision: task.revision, changes: { title: `${mark}-edited`, descriptionMd: mark } }),
    });
    expect(edited.status).toBe(200);
    const comment = await fetch(url(`/workspaces/${person.workspaceId}/tasks/${task.id}/comments`), {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...bearer(person.token), 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ bodyMd: mark }),
    });
    expect(comment.status).toBe(201);
    const marker = await createTaskOverHttp(person, 'Neutral probe');
    const markerIds = await activityIdsFor(marker.id);
    const seen: string[] = [];
    while (!markerIds.some((id) => seen.includes(id))) seen.push((await nextChange(reader)).id);

    expect(seen.length).toBeGreaterThanOrEqual(4);
    expect(reader.text()).not.toContain('MARK-UNIQUE');
    expect(logs.text()).not.toContain('MARK-UNIQUE');
    expect(tracing.spans().map((span) => tracing.exported(span)).join('\n')).not.toContain('MARK-UNIQUE');
    await reader.cancel();
  });
});

describe('[api:events-links-kind] the extraction of the links reaches the stream as links', () => {
  it('[api:events-links-kind] the extraction that writes a mention brings the change links with the id of the item, only to its workspace', async () => {
    const person = await newPerson();
    const stranger = await newPerson();
    const doc = (await core.createDoc(person.ctx, { title: 'Target live', location: { kind: 'list', id: person.listId } }, randomUUID())).response;
    const task = (await core.createTask(person.ctx, { listId: person.listId, title: 'Cites live', descriptionMd: `Ver ${doc.ref}` }, randomUUID(), clock.now())).response;
    const strangerDoc = (await core.createDoc(stranger.ctx, { title: 'Target from outside', location: { kind: 'list', id: stranger.listId } }, randomUUID())).response;
    const strangerTask = (await core.createTask(stranger.ctx, { listId: stranger.listId, title: 'From outside', descriptionMd: `Ver ${strangerDoc.ref}` }, randomUUID(), clock.now())).response;
    const reader = await openEvents(person.token);

    expect(await extractLinks(testDb.db, stranger.workspaceId, strangerTask.id)).toBe('published');
    expect(await extractLinks(testDb.db, person.workspaceId, task.id)).toBe('published');

    const change = await nextChangeOfKind(reader, 'links');
    expect(change).toEqual({ v: 1, ws: person.workspaceId, kind: 'links', id: task.id });
    await reader.cancel();
  });
});
