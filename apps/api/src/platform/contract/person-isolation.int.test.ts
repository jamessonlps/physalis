import { ActorId, ErrorResponse, FileResponse, UserId, WorkspaceId, type ExecutionContextInput } from '@physalis/contracts';
import { createCore, dispatchDueReminders, type ApiCore } from '@physalis/core';
import { createLogger } from '@physalis/telemetry';
import { insertChatMessage, openPersonSession, openTestDb, seedSynthetic, startTestS3, TEST_USER_PASSWORD, createUserActor, type RunningTestS3, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { movableClock, ORIGIN, TEST_AI } from '../../../test-kit/fake-core.ts';
import { documentRoutes, readOpenApiDocument } from '../../../test-kit/openapi-requests.ts';

type Scope = 'personal' | 'workspace' | 'no workspace';

const TAGS: Readonly<Record<string, { readonly scope: Scope; readonly reason: string }>> = {
  Health: { scope: 'no workspace', reason: 'probes of the process, without session' },
  Authentication: { scope: 'no workspace', reason: 'the account and the session of who asks (the /me is always their own)' },
  'Realtime': { scope: 'no workspace', reason: 'the stream carries only ids and type, of the workspaces of who opens it; the re-read goes through the routes of each tag' },
  Tasks: { scope: 'workspace', reason: 'tasks are of the workspace' },
  Trash: { scope: 'workspace', reason: 'the Trash keeps the deleted tasks of the workspace, which any person of it restores' },
  Search: { scope: 'workspace', reason: 'search tasks and docs of the workspace' },
  Reads: { scope: 'workspace', reason: 'hierarchy, lists and activity of the workspace; My work filters by the actor, with no id of another person in the request' },
  Structure: { scope: 'workspace', reason: 'spaces, folders and lists of the workspace' },
  Docs: { scope: 'workspace', reason: 'the docs are of the workspace' },
  Tags: { scope: 'workspace', reason: 'the tags are of the workspace' },
  'List statuses': { scope: 'workspace', reason: 'the statuses (routes .../lists/{listId}/statuses) are of the list, of the workspace' },
  Fields: { scope: 'workspace', reason: 'the fields are of the workspace' },
  Links: { scope: 'workspace', reason: 'the links are between tasks of the workspace' },
  'Reminders and notifications': { scope: 'personal', reason: 'the notifications are of the recipient; the reminders are of the task (of the workspace), see SHARED_IN_PERSONAL' },
  Comments: { scope: 'workspace', reason: 'the comments are of the task' },
  Favorites: { scope: 'personal', reason: 'the favorite is of the actor' },
  Views: { scope: 'workspace', reason: 'the saved views are of the list' },
  'Files and attachments': { scope: 'workspace', reason: "the attachments of task and doc are of the workspace; the file of a conversation is only theirs, its author's (checked below)" },
  AI: { scope: 'workspace', reason: 'the policy is of the space and the previews are of tasks and lists of the workspace' },
  Checklists: { scope: 'workspace', reason: 'the checklists are of the task' },
  Connections: { scope: 'workspace', reason: 'decision of the v1 gate: the connection is not filtered by who created it (persistence/connections.ts); one workspace per person in daily use' },
  'Agent sessions': { scope: 'workspace', reason: 'the work periods are of the connection, which is of the workspace (persistence/work-periods.ts)' },
  Plans: { scope: 'workspace', reason: 'any person of the workspace approves or refuses' },
  Imports: { scope: 'workspace', reason: 'the import is of the workspace' },
  Backup: { scope: 'workspace', reason: 'the backup is of the workspace' },
  Chat: { scope: 'personal', reason: 'the conversation is only of its author' },
  GitHub: { scope: 'workspace', reason: 'the GitHub token is of the workspace and the linked pull requests are of the task' },
  'Golden set': { scope: 'personal', reason: 'the review queue is only of who rated' },
};

const SHARED_IN_PERSONAL: Readonly<Record<string, string>> = {
  'GET /workspaces/{workspaceId}/tasks/{task}/reminders': 'the reminder is of the task: whoever is a member sees the reminders that are theirs',
  'POST /workspaces/{workspaceId}/tasks/{task}/reminders': 'the reminder is of the task',
  'DELETE /workspaces/{workspaceId}/reminders/{reminderId}': 'the reminder is of the task',
  'POST /workspaces/{workspaceId}/reminders/{reminderId}/retry': 'the reminder is of the task',
};

const clock = movableClock(new Date());
const MINUTE_MS = 60_000;
const key = () => randomUUID();

let testDb: TestDb;
let s3: RunningTestS3;
let core: ApiCore;
let app: ReturnType<typeof createApp>;
let first: ContractClient;
let second: ContractClient;
let firstCtx: ExecutionContextInput;
let secondCtx: ExecutionContextInput;
let base: string;

interface FirstWorld {
  readonly conversation: string;
  readonly question: string;
  readonly answer: string;
  readonly proposal: string;
  readonly candidate: string;
  readonly chatFile: string;
  readonly chatAttachment: string;
  readonly notification: string;
  readonly task: string;
  readonly list: string;
  readonly otherTask: string;
  readonly otherList: string;
  readonly token: string;
  readonly session: string;
}
let world: FirstWorld;

const PERSONAL_CASES = {
  chat: [
    'GET /chat/conversations/{conversationId}',
    'PATCH /chat/conversations/{conversationId}',
    'DELETE /chat/conversations/{conversationId}',
    'POST /chat/conversations/{conversationId}/messages',
    'POST /chat/conversations/{conversationId}/retry',
    'PUT /chat/conversations/{conversationId}/messages/{messageId}/rating',
    'DELETE /chat/conversations/{conversationId}/messages/{messageId}/rating',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/accept',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/proposals/{proposalId}/discard',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/edits/{editId}/undo',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/doc-actions/{actionId}/undo',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/doc-edits/{editId}/undo',
    'POST /chat/conversations/{conversationId}/messages/{messageId}/structure-actions/{actionId}/undo',
    'GET /chat/conversations/{conversationId}/export',
    'GET /chat/conversations/{conversationId}/usage',
  ],
  chatLists: ['GET /chat/conversations', 'POST /chat/conversations', 'GET /chat/context-options', 'POST /chat/messages'],
  golden: ['GET /golden-review', 'POST /golden-review/{candidateId}/decision'],
  favorites: ['GET /favorites', 'PUT /favorites/lists/{listId}', 'DELETE /favorites/lists/{listId}', 'PUT /favorites/tasks/{task}', 'DELETE /favorites/tasks/{task}'],
  notifications: [
    'GET /notifications',
    'GET /notifications/unread-count',
    'POST /notifications/read-all',
    'POST /notifications/{notificationId}/read',
    'POST /tasks/{task}/notifications/read',
  ],
} as const;
const exercised = new Set(
  Object.values(PERSONAL_CASES)
    .flat()
    .map((found) => found.replace(' /', ' /workspaces/{workspaceId}/')),
);

beforeAll(async () => {
  [testDb, s3] = await Promise.all([openTestDb({ max: 20 }), startTestS3()]);
  const logger = createLogger({ level: 'silent' });
  core = createCore(testDb.db, {
    storage: { endpoint: s3.endpoint, bucket: s3.bucket, accessKeyId: s3.app.accessKeyId, secretAccessKey: s3.app.secretAccessKey, region: s3.region, log: logger },
  });
  app = createApp({
    core,
    ai: TEST_AI,
    clock,
    config: { allowedOrigins: [ORIGIN], secureCookies: false, validateResponses: true, mcp: { rateLimitPerMinute: 120, responseTokenLimit: 8000, allowedOrigins: [] }, google: null },
    logger,
  });
  const token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  const user = await core.authenticate(token, clock.now());
  if (user === null) throw new Error('the login session should open');
  const [aurora] = (await seedSynthetic(testDb)).workspaces;
  const actorId = await core.resolveActor(UserId.parse(user.id), WorkspaceId.parse(aurora.id));
  if (actorId === null) throw new Error('the dev user should be a member of Aurora');
  firstCtx = { workspaceId: aurora.id, actorId: ActorId.parse(actorId) };
  base = `/workspaces/${aurora.id}`;
  first = createClient(app, token);

  const { actor } = await createUserActor(testDb.db, { workspaceId: aurora.id, name: 'Second person' });
  secondCtx = { workspaceId: aurora.id, actorId: actor.id };
  second = createClient(app, (await openPersonSession(testDb.db, { workspaceId: aurora.id, actorId: actor.id })).token);

  const now = clock.now();
  const hierarchy = await core.getHierarchy(firstCtx);
  const lists = hierarchy.spaces.flatMap((space) => space.folders.flatMap((folder) => folder.lists).concat(space.lists));
  const [list, otherList] = lists;
  if (list === undefined || otherList === undefined) throw new Error('Aurora should have two lists');
  const task = (await core.createTask(firstCtx, { listId: list.id, title: 'Task of the first person' }, key(), now)).response.id;
  const otherTask = (await core.createTask(firstCtx, { listId: list.id, title: 'Another task' }, key(), now)).response.id;

  const conversation = (await core.createConversation(firstCtx, { title: 'Chat of the first person' }, key())).response.id;
  const question = (await insertChatMessage(testDb.db, { workspaceId: aurora.id, conversationItemId: conversation, authorActorId: firstCtx.actorId, parts: [{ type: 'text', text: 'Question' }] })).id;
  const proposal = randomUUID();
  const answer = (
    await insertChatMessage(testDb.db, {
      workspaceId: aurora.id,
      conversationItemId: conversation,
      role: 'assistant',
      parts: [
        { type: 'text', text: 'Answer' },
        { type: 'task_proposal', proposalId: proposal, listId: null, tasks: [{ title: 'Task proposed', description: null, dueDate: null, priority: null }] },
      ],
    })
  ).id;
  await core.rateChatMessage(firstCtx, conversation, answer, { rating: 'down', reason: 'not_found' }, key());
  const candidate = (await core.listGoldenReview(firstCtx, { state: 'pending' })).items.find((found) => found.answer.id === answer)?.id;
  if (candidate === undefined) throw new Error('the rating should have gone to the queue');

  const bytes = Buffer.concat([Buffer.from('notes of the conversation '), randomBytes(16)]);
  const uploaded = await app.request(`${base}/files?name=${encodeURIComponent('notes.txt')}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Length': String(bytes.length) },
    body: bytes,
  });
  expect(uploaded.status).toBe(201);
  const chatFile = FileResponse.parse(await uploaded.json()).id;
  const chatAttachment = (await core.addAttachment(firstCtx, conversation, { fileId: chatFile }, key())).response.id;

  await core.createReminder(firstCtx, task, { kind: 'at', at: new Date(now.getTime() + MINUTE_MS).toISOString() }, key(), now);
  await dispatchDueReminders(testDb.db, aurora.id, new Date(now.getTime() + 2 * MINUTE_MS), { lastAttempt: false });
  const [notification] = (await core.listNotifications(firstCtx, { limit: 5 })).items;
  if (notification === undefined) throw new Error('the trigger should have generated the notification');

  await core.setFavorite(firstCtx, { kind: 'list', id: list.id }, key());
  await core.setFavorite(firstCtx, { kind: 'task', id: task }, key());

  const created = (await core.createConnection(firstCtx, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: ['tasks:write'], places: [{ kind: 'workspace' }] }, key(), now)).response.connection;
  await core.createTask({ workspaceId: firstCtx.workspaceId, actorId: created.agent.id, tokenId: created.id }, { listId: list.id, title: 'Task from the agent' }, key(), now);
  const session = (await core.listWorkPeriods(firstCtx, created.id, {}, now)).items[0]?.id ?? '';

  world = {
    conversation,
    question,
    answer,
    proposal,
    candidate,
    chatFile,
    chatAttachment,
    notification: notification.id,
    task,
    list: list.id,
    otherTask,
    otherList: otherList.id,
    token: created.id,
    session,
  };
}, 360_000);

afterAll(async () => {
  await testDb.dispose();
  await s3.stop();
});

interface Outcome {
  readonly status: number;
  readonly body: string;
}

const outcome = async (response: Response | Promise<Response>): Promise<Outcome> => {
  const done = await response;
  return { status: done.status, body: await done.text() };
};

function withoutTrace(result: Outcome) {
  const parsed = ErrorResponse.safeParse(JSON.parse(result.body === '' ? 'null' : result.body));
  if (!parsed.success) return result;
  const { traceId, ...error } = parsed.data.error;
  expect(traceId).toMatch(/^[0-9a-f]{32}$/);
  return { status: result.status, error };
}

async function sameAsMissing(cases: readonly { readonly theirs: () => Promise<Response>; readonly missing: () => Promise<Response> }[]) {
  const before = await databaseFingerprint(testDb.db.$client);
  for (const { theirs, missing } of cases) {
    const [got, expected] = [await outcome(theirs()), await outcome(missing())];
    expect(got.status, got.body).toBe(404);
    expect(withoutTrace(got)).toEqual(withoutTrace(expected));
  }
  expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
}

const ask = () => ({ messageId: randomUUID(), text: 'What is due today?', context: [], provider: 'fake', model: 'fake-chat' });
const retry = () => ({ answerId: randomUUID(), provider: 'fake', model: 'fake-chat' });

function postStream(client: 'first' | 'second', path: string, body: unknown): Promise<Response> {
  const target = client === 'first' ? first : second;
  return target.post(path, undefined, body);
}

describe('[api:per-person-isolation] what belongs to one person does not come out for another person of the same workspace', () => {
  it('[api:per-person-isolation] every openapi.json tag is classified, and every personal route has a case', () => {
    const document = readOpenApiDocument();
    const paths = z.record(z.string(), z.record(z.string(), z.unknown())).parse(document['paths']);
    const byTag = new Map<string, string[]>();
    for (const [path, operations] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        const parsed = z.object({ tags: z.array(z.string()) }).safeParse(operation);
        if (!parsed.success) throw new Error(`${method.toUpperCase()} ${path} has no tag`);
        for (const tag of parsed.data.tags) byTag.set(tag, [...(byTag.get(tag) ?? []), `${method.toUpperCase()} ${path}`]);
      }
    }
    expect([...byTag.keys()].sort()).toEqual(Object.keys(TAGS).sort());
    for (const [tag, routes] of byTag) {
      const classification = TAGS[tag];
      expect(classification?.reason.trim(), tag).not.toBe('');
      if (classification?.scope === 'no workspace') expect(routes.filter((found) => found.includes('{workspaceId}')), tag).toEqual([]);
      if (classification?.scope === 'personal') {
        expect(routes.filter((found) => !exercised.has(found) && !(found in SHARED_IN_PERSONAL)), tag).toEqual([]);
      }
    }
    expect(documentRoutes(document, (path) => path.includes('{workspaceId}')).length).toBeGreaterThan(30);
    for (const shared of Object.keys(SHARED_IN_PERSONAL)) expect([...(byTag.get('Reminders and notifications') ?? [])]).toContain(shared);
  });

  it('[api:per-person-isolation] Chat: the conversation, the messages, the rating, the task proposal, the undo of the Brain edit, the export and the usage of the first person are a 404 for the second, without writing', async () => {
    const conv = (id: string) => `${base}/chat/conversations/${id}`;
    const missing = randomUUID();
    await sameAsMissing([
      { theirs: () => second.get(conv(world.conversation)), missing: () => second.get(conv(missing)) },
      { theirs: () => second.patch(conv(world.conversation), key(), { title: 'Mine' }), missing: () => second.patch(conv(missing), key(), { title: 'Mine' }) },
      { theirs: () => second.delete(conv(world.conversation), key()), missing: () => second.delete(conv(missing), key()) },
      { theirs: () => postStream('second', `${conv(world.conversation)}/messages`, ask()), missing: () => postStream('second', `${conv(missing)}/messages`, ask()) },
      { theirs: () => postStream('second', `${conv(world.conversation)}/retry`, retry()), missing: () => postStream('second', `${conv(missing)}/retry`, retry()) },
      {
        theirs: () => second.put(`${conv(world.conversation)}/messages/${world.answer}/rating`, key(), { rating: 'up' }),
        missing: () => second.put(`${conv(missing)}/messages/${randomUUID()}/rating`, key(), { rating: 'up' }),
      },
      {
        theirs: () => second.delete(`${conv(world.conversation)}/messages/${world.answer}/rating`, key()),
        missing: () => second.delete(`${conv(missing)}/messages/${randomUUID()}/rating`, key()),
      },
      {
        theirs: () => second.post(`${conv(world.conversation)}/messages/${world.answer}/proposals/${world.proposal}/accept`, key(), { listId: world.list, taskIndexes: [0] }),
        missing: () => second.post(`${conv(missing)}/messages/${randomUUID()}/proposals/${randomUUID()}/accept`, key(), { listId: world.list, taskIndexes: [0] }),
      },
      {
        theirs: () => second.post(`${conv(world.conversation)}/messages/${world.answer}/proposals/${world.proposal}/discard`, key(), undefined),
        missing: () => second.post(`${conv(missing)}/messages/${randomUUID()}/proposals/${randomUUID()}/discard`, key(), undefined),
      },
      {
        theirs: () => second.post(`${conv(world.conversation)}/messages/${world.answer}/edits/${randomUUID()}/undo`, key(), undefined),
        missing: () => second.post(`${conv(missing)}/messages/${randomUUID()}/edits/${randomUUID()}/undo`, key(), undefined),
      },
      {
        theirs: () => second.post(`${conv(world.conversation)}/messages/${world.answer}/doc-edits/${randomUUID()}/undo`, key(), undefined),
        missing: () => second.post(`${conv(missing)}/messages/${randomUUID()}/doc-edits/${randomUUID()}/undo`, key(), undefined),
      },
      {
        theirs: () => second.post(`${conv(world.conversation)}/messages/${world.answer}/structure-actions/${randomUUID()}/undo`, key(), undefined),
        missing: () => second.post(`${conv(missing)}/messages/${randomUUID()}/structure-actions/${randomUUID()}/undo`, key(), undefined),
      },
      { theirs: () => second.get(`${conv(world.conversation)}/export?format=md`), missing: () => second.get(`${conv(missing)}/export?format=md`) },
      { theirs: () => second.get(`${conv(world.conversation)}/usage`), missing: () => second.get(`${conv(missing)}/usage`) },
    ]);
    const own = await first.get(conv(world.conversation));
    expect(own.status).toBe(200);
    expect(await own.text()).toContain(world.answer);
  });

  it('[api:per-person-isolation] Chat: the second person\'s conversation list and context menu have nothing of the first\'s; what the second creates stays only with them', async () => {
    const before = await databaseFingerprint(testDb.db.$client);
    const theirList = await outcome(second.get(`${base}/chat/conversations`));
    expect(theirList.status).toBe(200);
    expect(theirList.body).not.toContain(world.conversation);
    const options = await outcome(second.get(`${base}/chat/context-options`));
    expect(options.status).toBe(200);
    expect(options.body).not.toContain(world.chatFile);
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);

    expect(await (await first.get(`${base}/chat/conversations`)).text()).toContain(world.conversation);
    expect(await (await first.get(`${base}/chat/context-options`)).text()).toContain(world.chatFile);

    const created = await second.post(`${base}/chat/conversations`, key(), { title: 'Chat of the second person' });
    expect(created.status).toBe(201);
    const { id } = z.object({ id: z.string() }).parse(await created.json());
    expect(await (await first.get(`${base}/chat/conversations`)).text()).not.toContain(id);
    expect((await first.get(`${base}/chat/conversations/${id}`)).status).toBe(404);

    const beforeFirst = await databaseFingerprint(testDb.db.$client);
    for (const messageId of [world.question, world.answer]) {
      const taken = await postStream('second', `${base}/chat/messages`, { ...ask(), messageId });
      expect(taken.status).toBe(422);
      expect(taken.headers.get('content-type')).toContain('application/json');
      const body = await taken.text();
      expect(body).toContain('message_id_taken');
      expect(body).not.toContain(world.conversation);
    }
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(beforeFirst);
  });

  it('[api:per-person-isolation] Golden set: the second person\'s queue does not have the first\'s candidate, and deciding on it is a 404 without writing', async () => {
    const before = await databaseFingerprint(testDb.db.$client);
    const queue = await outcome(second.get(`${base}/golden-review`));
    expect(queue.status).toBe(200);
    expect(queue.body).not.toContain(world.candidate);
    expect(await databaseFingerprint(testDb.db.$client)).toEqual(before);
    await sameAsMissing([
      {
        theirs: () => second.post(`${base}/golden-review/${world.candidate}/decision`, key(), { decision: 'reject' }),
        missing: () => second.post(`${base}/golden-review/${randomUUID()}/decision`, key(), { decision: 'reject' }),
      },
    ]);
    expect(await (await first.get(`${base}/golden-review`)).text()).toContain(world.candidate);
  });

  it('[api:per-person-isolation] Favorites: the first person\'s do not appear for the second, and what the second marks or unmarks does not touch them', async () => {
    const firstFavorites = async () => (await first.get(`${base}/favorites`)).text();
    const mine = await firstFavorites();
    expect(mine).toContain(world.list);
    expect(mine).toContain(world.task);

    const theirs = await outcome(second.get(`${base}/favorites`));
    expect(theirs.status).toBe(200);
    expect(theirs.body).not.toContain(world.list);
    expect(theirs.body).not.toContain(world.task);

    const unsetTheirs = await outcome(second.delete(`${base}/favorites/lists/${world.list}`, key()));
    const unsetNobody = await outcome(second.delete(`${base}/favorites/lists/${world.otherList}`, key()));
    const sameUnset = (theirs: Outcome, nobody: Outcome, theirsId: string, nobodyId: string) => {
      expect(theirs.status).toBe(nobody.status);
      expect(theirs.body.replace(theirsId, 'TARGET')).toBe(nobody.body.replace(nobodyId, 'TARGET'));
    };
    sameUnset(unsetTheirs, unsetNobody, world.list, world.otherList);
    const unsetTask = await outcome(second.delete(`${base}/favorites/tasks/${world.task}`, key()));
    const unsetNobodyTask = await outcome(second.delete(`${base}/favorites/tasks/${world.otherTask}`, key()));
    sameUnset(unsetTask, unsetNobodyTask, world.task, world.otherTask);
    expect(await firstFavorites()).toEqual(mine);

    expect((await second.put(`${base}/favorites/lists/${world.list}`, key(), {})).status).toBeLessThan(300);
    expect((await second.put(`${base}/favorites/tasks/${world.task}`, key(), {})).status).toBeLessThan(300);
    expect(await (await second.get(`${base}/favorites`)).text()).toContain(world.list);
    expect(await firstFavorites()).toEqual(mine);
  });

  it('[api:per-person-isolation] Notifications: the first person\'s do not appear, are not counted and are not read by the second', async () => {
    const firstState = async () => [await (await first.get(`${base}/notifications`)).text(), await (await first.get(`${base}/notifications/unread-count`)).text()];
    const before = await firstState();
    expect(before[0]).toContain(world.notification);

    const list = await outcome(second.get(`${base}/notifications`));
    expect(list.status).toBe(200);
    expect(list.body).not.toContain(world.notification);
    expect(JSON.parse((await outcome(second.get(`${base}/notifications/unread-count`))).body)).toEqual({ unread: 0 });

    await sameAsMissing([
      {
        theirs: () => second.post(`${base}/notifications/${world.notification}/read`, key(), {}),
        missing: () => second.post(`${base}/notifications/${randomUUID()}/read`, key(), {}),
      },
    ]);
    expect((await second.post(`${base}/notifications/read-all`, key(), {})).status).toBeLessThan(300);
    expect((await second.post(`${base}/tasks/${world.task}/notifications/read`, key(), {})).status).toBeLessThan(300);
    expect(await firstState()).toEqual(before);
  });

  it('[api:per-person-isolation] connections and their work periods belong to the workspace: the second person sees the first\'s', async () => {
    expect(TAGS['Connections']?.scope).toBe('workspace');
    expect(TAGS['Agent sessions']?.scope).toBe('workspace');
    expect(await (await second.get(`${base}/connections`)).text()).toContain(world.token);
    expect(await (await second.get(`${base}/agent-sessions?connectionId=${world.token}`)).text()).toContain(world.session);
    expect((await second.get(`${base}/agent-sessions/${world.session}`)).status).toBe(200);
  });

  it('[api:per-person-isolation] the file attached only to the first person\'s conversation does not come out for the second: neither the content, nor the link, nor the list', async () => {
    const ownTask = (await core.createTask(secondCtx, { listId: world.list, title: 'Task of the second person' }, key(), clock.now())).response.id;
    const missing = randomUUID();
    await sameAsMissing([
      { theirs: () => second.get(`${base}/files/${world.chatFile}/content`), missing: () => second.get(`${base}/files/${missing}/content`) },
      { theirs: () => second.get(`${base}/items/${world.conversation}/attachments`), missing: () => second.get(`${base}/items/${missing}/attachments`) },
      {
        theirs: () => second.post(`${base}/items/${ownTask}/attachments`, key(), { fileId: world.chatFile }),
        missing: () => second.post(`${base}/items/${ownTask}/attachments`, key(), { fileId: missing }),
      },
      { theirs: () => second.delete(`${base}/files/${world.chatFile}`, key()), missing: () => second.delete(`${base}/files/${missing}`, key()) },
      {
        theirs: () => second.delete(`${base}/items/${world.conversation}/attachments/${world.chatAttachment}`, key()),
        missing: () => second.delete(`${base}/items/${missing}/attachments/${world.chatAttachment}`, key()),
      },
    ]);
    const own = await first.get(`${base}/files/${world.chatFile}/content`);
    expect(own.status).toBe(200);
    expect(Buffer.from(await own.arrayBuffer()).toString('utf8')).toContain('notes of the conversation');
    expect(await (await first.get(`${base}/items/${world.conversation}/attachments`)).text()).toContain(world.chatAttachment);
  });
});
