import {
  DOC_EDITOR_SCHEMA_VERSION,
  DocId,
  ErrorResponse,
  ListTasksOutput,
  SearchTasksPage,
  TaskOutput,
  UndoAgentSessionPreview,
  WorkPeriodOutput,
  WorkspaceId,
  type TaskChanges,
} from '@physalis/contracts';
import { createCore, openCollabStore, openCore, type ApiCore } from '@physalis/core';
import {
  collabStoreInput,
  createCoreFixture,
  createList,
  endSession,
  grantAgentSession,
  idempotencyEntries,
  openTestDb,
  operationContent,
  seedSynthetic,
  taskState,
  TEST_SERIALIZER_VERSION,
  TEST_USER_PASSWORD,
  undoActivity,
  versionContent,
  workspaceSnapshot,
  type AgentGrant,
  type CoreFixture,
  type SeededWorkspace,
  type TestDb,
} from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, createContractApp, loginOverHttp, type ContractApp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { movableClock, ORIGIN } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';

const T0 = new Date('2026-11-06T12:00:00.000Z');
const clock = movableClock(T0);
const tracing = installTracing();

let testDb: TestDb;
let core: ApiCore;
let app: ContractApp;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let stranger: CoreFixture;
let strangerSessionId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createContractApp(core, clock);
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
  const strangerAgent = await grantAgentSession(testDb.db, { ctx: stranger.ctx, agentActorId: stranger.agentActorId, now: T0 });
  await core.createTask(strangerAgent.ctx, { listId: stranger.listId, title: 'Imported in the foreign workspace' }, 'foreign-1', T0);
  strangerSessionId = strangerAgent.sessionId;
});

afterAll(async () => {
  await testDb.dispose();
  await tracing.dispose();
});

const base = (workspace: { id: string }) => `/workspaces/${workspace.id}`;
const undoUrl = (workspace: { id: string }, sessionId: string) => `${base(workspace)}/agent-sessions/${sessionId}/undo`;

let counter = 0;
const nextKey = (label: string) => `${label}-${String((counter += 1))}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const previewOf = async (workspace: { id: string }, sessionId: string) => api.get(undoUrl(workspace, sessionId));
const applyOf = async (workspace: { id: string }, sessionId: string, key: string = nextKey('undo')) => api.post(undoUrl(workspace, sessionId), key, undefined);

function wordOf(n: number): string {
  return `zq${'abcdefghijklmnop'.slice(n, n + 3)}x`;
}

async function freshList(workspace: SeededWorkspace, name: string) {
  const { list } = await createList(testDb.db, { workspaceId: workspace.id, spaceId: workspace.spaceIds[0], name });
  return list;
}

async function userCreates(workspace: SeededWorkspace, body: { listId: string; title: string; parentTaskId?: string }): Promise<TaskOutput> {
  const response = await api.post(`${base(workspace)}/tasks`, nextKey('person'), body);
  expect(response.status).toBe(201);
  return TaskOutput.parse(await response.json());
}

async function userEdits(workspace: SeededWorkspace, task: TaskOutput, changes: TaskChanges): Promise<TaskOutput> {
  const response = await api.patch(`${base(workspace)}/tasks/${task.id}`, nextKey('edit'), { expectedRevision: task.revision, changes });
  expect(response.status).toBe(200);
  return TaskOutput.parse(await response.json());
}

async function agentCreates(grant: AgentGrant, input: { listId: string; title: string }): Promise<TaskOutput> {
  const { response } = await core.createTask(grant.ctx, input, nextKey('agent'), T0);
  return core.getTask(grant.ctx, response.id);
}

async function agentEdits(grant: AgentGrant, task: TaskOutput, changes: TaskChanges): Promise<void> {
  const current = await core.getTask(grant.ctx, task.id);
  await core.updateTask(grant.ctx, { taskId: task.id, expectedRevision: current.revision, changes }, nextKey('agent'), T0);
}

async function endViaApi(workspace: SeededWorkspace, sessionId: string): Promise<void> {
  await endSession(core, { workspaceId: workspace.id, actorId: workspace.userActorId }, sessionId, T0);
  const response = await api.get(`${base(workspace)}/agent-sessions/${sessionId}`);
  expect(response.status).toBe(200);
  expect(WorkPeriodOutput.parse(await response.json()).state).toBe('closed');
}

interface Importation {
  readonly word: string;
  readonly listId: string;
  readonly grant: AgentGrant;
  readonly sessionId: string;
  readonly existing: TaskOutput;
  readonly existingOriginal: TaskOutput;
  readonly a: TaskOutput;
  readonly b: TaskOutput;
}

async function importation(workspace: SeededWorkspace, n: number): Promise<Importation> {
  const word = wordOf(n);
  const list = await freshList(workspace, `Import ${word}`);
  const existingOriginal = await userCreates(workspace, { listId: list.id, title: `Existing ${word}` });
  const grant = await grantAgentSession(testDb.db, { ctx: { workspaceId: workspace.id, actorId: workspace.userActorId }, agentActorId: workspace.agentActorId, now: T0 });
  const a = await agentCreates(grant, { listId: list.id, title: `Imported A ${word}` });
  const b = await agentCreates(grant, { listId: list.id, title: `Imported B ${word}` });
  await agentEdits(grant, existingOriginal, { title: `Existing rewritten ${word}`, priority: 'high' });
  await agentEdits(grant, b, { priority: 'normal' });
  const existing = await core.getTask(grant.ctx, existingOriginal.id);
  const editedB = await userEdits(workspace, await core.getTask(grant.ctx, b.id), { title: `Imported B reviewed ${word}` });
  return { word, listId: list.id, grant, sessionId: grant.sessionId, existing, existingOriginal, a, b: editedB };
}

const item = (task: { id: string; ref: string }, title: string, effect: string, reason: string) => ({ itemId: task.id, ref: task.ref, title, effect, reason, detail: null });

describe('[api:undo-preview] undo preview', () => {
  it('[api:undo-preview] shows the effect and the reason of each task touched by the session, in the order of the first touch, with the current title', async () => {
    const run = await importation(aurora, 0);
    const mother = await agentCreates(run.grant, { listId: run.listId, title: `Imported parent ${run.word}` });
    await userCreates(aurora, { listId: run.listId, title: `Subtask mine ${run.word}`, parentTaskId: mother.id });
    await endViaApi(aurora, run.sessionId);

    const response = await previewOf(aurora, run.sessionId);

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(UndoAgentSessionPreview.parse(await response.json())).toEqual({
      sessionId: run.sessionId,
      items: [
        item(run.a, `Imported A ${run.word}`, 'archive', 'created_by_session'),
        item(run.b, `Imported B reviewed ${run.word}`, 'preserve', 'changed_after_session'),
        item(run.existing, `Existing rewritten ${run.word}`, 'restore', 'changed_by_session'),
        item(mother, `Imported parent ${run.word}`, 'conflict', 'child_created_after'),
      ],
      alreadyUndone: 0,
      comments: [],
      docs: [],
      containers: [],
      renames: [],
      moves: [],
    });
  });

  it('[api:undo-preview] shows the spaces and lists the session created and that would be archived', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: { workspaceId: aurora.id, actorId: aurora.userActorId }, agentActorId: aurora.agentActorId, now: T0 });
    const space = await core.createSpace(grant.ctx, { name: 'Agent space' }, nextKey('agent'), T0);
    const list = await core.createList(grant.ctx, { spaceId: space.response.id, name: 'Agent list' }, nextKey('agent'), T0);
    const other = await core.createList(grant.ctx, { spaceId: space.response.id, name: 'Another list from the agent' }, nextKey('agent'), T0);
    await endViaApi(aurora, grant.sessionId);

    const preview = UndoAgentSessionPreview.parse(await (await previewOf(aurora, grant.sessionId)).json());

    const archive = (kind: 'space' | 'list', id: string, name: string) => ({ kind, id, name, effect: 'archive', reason: 'created_by_session' });
    expect(preview).toEqual({
      sessionId: grant.sessionId,
      items: [],
      comments: [],
      docs: [],
      containers: [archive('list', list.response.id, 'Agent list'), archive('list', other.response.id, 'Another list from the agent'), archive('space', space.response.id, 'Agent space')],
      renames: [],
      moves: [],
      alreadyUndone: 0,
    });
  });

  it('[api:undo-preview] the text the session wrote in a doc that already existed: the passage that goes back, with the number of passages', async () => {
    const queued = openCore(testDb.connectionString);
    const collab = openCollabStore(testDb.connectionString);
    try {
      const ctx = { workspaceId: aurora.id, actorId: aurora.userActorId };
      const { response: doc } = await core.createDoc(ctx, { title: "The person's doc", location: { kind: 'space', id: aurora.spaceIds[0] }, contentMd: 'Text.' }, nextKey('doc'));
      const docKey = { workspaceId: WorkspaceId.parse(aurora.id), docItemId: DocId.parse(doc.id) };
      await collab.storeBaseline({ ...docKey, ...versionContent('Text.'), schemaVersion: DOC_EDITOR_SCHEMA_VERSION, serializerVersion: TEST_SERIALIZER_VERSION });
      const grant = await grantAgentSession(testDb.db, { ctx, agentActorId: aurora.agentActorId, now: T0 });
      const { response: appended } = await queued.core.appendToDoc(grant.ctx, doc.id, { contentMd: 'From the agent.' }, nextKey('agent'), T0);
      await collab.store(
        collabStoreInput({
          ...docKey,
          state: new Uint8Array([1, 2, 3]),
          projectionMd: 'Text.\n\nFrom the agent.',
          appliedOperationIds: [appended.operationId],
          schemaVersion: DOC_EDITOR_SCHEMA_VERSION,
          operationContents: [operationContent(appended.operationId, 'Text.', 'Text.\n\nFrom the agent.')],
        }),
      );
      await endViaApi(aurora, grant.sessionId);

      const preview = UndoAgentSessionPreview.parse(await (await previewOf(aurora, grant.sessionId)).json());

      expect(preview.docs).toEqual([{ docId: doc.id, ref: doc.ref, title: "The person's doc", effect: 'restore', reason: 'doc_text_by_session', detail: { kind: 'doc_text', hunks: 1 } }]);
    } finally {
      await collab.close();
      await queued.close();
    }
  });

  it('[api:undo-preview] writes nothing: neither task, nor activity, nor idempotency key, and the active session also has a preview', async () => {
    const run = await importation(aurora, 1);
    const tasksOf = () => Promise.all([run.a, run.b, run.existing].map((task) => taskState(testDb.db, aurora.id, task.id)));
    const snapshot = await workspaceSnapshot(testDb.db, aurora.id);
    const keys = await idempotencyEntries(testDb.db, aurora.id);
    const states = await tasksOf();

    const whileActive = await previewOf(aurora, run.sessionId);
    const again = await previewOf(aurora, run.sessionId);

    expect([whileActive.status, again.status]).toEqual([200, 200]);
    const first = UndoAgentSessionPreview.parse(await whileActive.json());
    expect(first.items.map((entry) => entry.effect)).toEqual(['archive', 'preserve', 'restore']);
    expect(UndoAgentSessionPreview.parse(await again.json())).toEqual(first);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(snapshot);
    expect(await idempotencyEntries(testDb.db, aurora.id)).toEqual(keys);
    expect(await tasksOf()).toEqual(states);
    expect(await undoActivity(testDb.db, aurora.id)).toEqual([]);

    await endViaApi(aurora, run.sessionId);
    const ended = await workspaceSnapshot(testDb.db, aurora.id);
    const afterEnd = await previewOf(aurora, run.sessionId);

    expect(UndoAgentSessionPreview.parse(await afterEnd.json())).toEqual(first);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(ended);
    expect(await tasksOf()).toEqual(states);
  });

  it('[api:undo-preview] after applying, the preview lists only what has not yet been undone and counts what already was', async () => {
    const run = await importation(aurora, 2);
    await endViaApi(aurora, run.sessionId);
    await applyOf(aurora, run.sessionId);

    const preview = UndoAgentSessionPreview.parse(await (await previewOf(aurora, run.sessionId)).json());

    expect(preview.alreadyUndone).toBe(2);
    expect(preview.items).toEqual([item(run.b, `Imported B reviewed ${run.word}`, 'preserve', 'changed_after_session')]);
  });
});

describe('[api:undo-import] undoing an agent import', () => {
  it('[api:undo-import] archives the created ones, restores the changed ones, preserves its edit, and the list and the search reflect it', async () => {
    const run = await importation(aurora, 3);
    await endViaApi(aurora, run.sessionId);
    const preview = UndoAgentSessionPreview.parse(await (await previewOf(aurora, run.sessionId)).json());
    const bBefore = await taskState(testDb.db, aurora.id, run.b.id);

    const response = await applyOf(aurora, run.sessionId, 'undo-import');

    expect(response.status).toBe(200);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(UndoAgentSessionPreview.parse(await response.json())).toEqual({
      ...preview,
      items: preview.items.map((entry) => (entry.itemId === run.existing.id ? { ...entry, title: `Existing ${run.word}` } : entry)),
    });
    expect(preview.items.map((entry) => [entry.itemId, entry.effect])).toEqual([
      [run.a.id, 'archive'],
      [run.b.id, 'preserve'],
      [run.existing.id, 'restore'],
    ]);
    const archivedA = await taskState(testDb.db, aurora.id, run.a.id);
    expect(archivedA.archivedAt).not.toBeNull();
    expect(await taskState(testDb.db, aurora.id, run.existing.id)).toMatchObject({
      title: `Existing ${run.word}`,
      priority: run.existingOriginal.priority,
      archivedAt: null,
      revision: run.existing.revision + 1,
    });
    expect(await taskState(testDb.db, aurora.id, run.b.id)).toEqual(bBefore);
    const list = ListTasksOutput.parse(await (await api.get(`${base(aurora)}/lists/${run.listId}/tasks`)).json());
    expect(list.items.map((task) => task.id).sort()).toEqual([run.existing.id, run.b.id].sort());
    expect(list.total).toBe(2);
    const search = SearchTasksPage.parse(await (await api.get(`${base(aurora)}/search/tasks?q=${run.word}`)).json());
    expect(search.items.map((hit) => hit.id).sort()).toEqual([run.existing.id, run.b.id].sort());
    const compensations = await undoActivity(testDb.db, aurora.id);
    const touched: (string | null)[] = [run.a.id, run.b.id, run.existing.id];
    expect(compensations.filter((entry) => touched.includes(entry.itemId)).map((entry) => entry.itemId)).toEqual([run.a.id, run.existing.id]);
    expect(compensations.every((entry) => entry.actorId === aurora.userActorId && entry.sessionId === null)).toBe(true);
  });

  it('[api:undo-import] repeating the request returns 200 with Idempotency-Replayed and the same response, without undoing again', async () => {
    const run = await importation(aurora, 4);
    await endViaApi(aurora, run.sessionId);
    const first = await applyOf(aurora, run.sessionId, 'undo-repeated');
    const firstBody = UndoAgentSessionPreview.parse(await first.json());
    const snapshot = await workspaceSnapshot(testDb.db, aurora.id);
    const compensations = await undoActivity(testDb.db, aurora.id);

    const replay = await applyOf(aurora, run.sessionId, 'undo-repeated');

    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(UndoAgentSessionPreview.parse(await replay.json())).toEqual(firstBody);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(snapshot);
    expect(await undoActivity(testDb.db, aurora.id)).toEqual(compensations);
  });

  it('[api:undo-import] another key after applying does not compensate again: the response brings what is left and how many had already been undone', async () => {
    const run = await importation(aurora, 5);
    await endViaApi(aurora, run.sessionId);
    await applyOf(aurora, run.sessionId);
    const compensations = await undoActivity(testDb.db, aurora.id);

    const second = await applyOf(aurora, run.sessionId);

    expect(second.status).toBe(200);
    expect(second.headers.get('Idempotency-Replayed')).toBeNull();
    expect(UndoAgentSessionPreview.parse(await second.json())).toMatchObject({ alreadyUndone: 2, items: [{ itemId: run.b.id, effect: 'preserve' }] });
    expect(await undoActivity(testDb.db, aurora.id)).toEqual(compensations);
  });

  it('[api:undo-import] the open period is undone at once and closed by the undo; the same key repeats with Idempotency-Replayed', async () => {
    const run = await importation(aurora, 6);

    const applied = await applyOf(aurora, run.sessionId, 'undo-early');

    expect(applied.status).toBe(200);
    expect(applied.headers.get('Idempotency-Replayed')).toBeNull();
    expect((await taskState(testDb.db, aurora.id, run.a.id)).archivedAt).not.toBeNull();
    expect(WorkPeriodOutput.parse(await (await api.get(`${base(aurora)}/agent-sessions/${run.sessionId}`)).json()).state).toBe('closed');
    const again = await applyOf(aurora, run.sessionId, 'undo-early');
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:undo-import] the same key with another session gives 409 idempotency, and the other session is not undone', async () => {
    const first = await importation(aurora, 7);
    await endViaApi(aurora, first.sessionId);
    const second = await importation(aurora, 8);
    await endViaApi(aurora, second.sessionId);
    expect((await applyOf(aurora, first.sessionId, 'undo-stuck-key')).status).toBe(200);

    const reused = await applyOf(aurora, second.sessionId, 'undo-stuck-key');

    expect(reused.status).toBe(409);
    expect((await errorOf(reused)).details).toEqual({ reason: 'idempotency' });
    expect((await taskState(testDb.db, aurora.id, second.a.id)).archivedAt).toBeNull();
  });

  it('[api:undo-import] the response trace_id stays in the compensations, and the core’s session.undo span carries the undone session and no title', async () => {
    const run = await importation(aurora, 9);
    await endViaApi(aurora, run.sessionId);
    tracing.reset();

    const response = await applyOf(aurora, run.sessionId);
    const preview = await previewOf(aurora, run.sessionId);

    const traceId = response.headers.get('X-Trace-Id');
    expect(response.status).toBe(200);
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect((await undoActivity(testDb.db, aurora.id)).filter((entry) => entry.itemId === run.a.id).map((entry) => entry.traceId)).toEqual([traceId]);
    for (const [name, status] of [['session.undo', response.status], ['session.undo_preview', preview.status]] as const) {
      const [span, ...others] = tracing.spansNamed(name);
      if (span === undefined) throw new Error(`the core did not open the span ${name}`);
      expect(status).toBe(200);
      expect(others).toEqual([]);
      expect(span.attributes).toMatchObject({ workspace_id: aurora.id, session_id: run.sessionId });
      expect(tracing.exported(span)).not.toContain(run.word);
    }
  });
});

describe('[api:undo-person-only] the agent does not see the preview nor undo', () => {
  it('[api:undo-person-only] the MCP token, in Bearer or in the cookie, gives 401 on both routes, and nothing is written', async () => {
    const run = await importation(aurora, 10);
    await endViaApi(aurora, run.sessionId);
    const snapshot = await workspaceSnapshot(testDb.db, aurora.id);
    const url = undoUrl(aurora, run.sessionId);
    const headers = { 'Idempotency-Key': 'agent-undo', Origin: ORIGIN };

    const responses = [
      await app.request(url, { headers: { Authorization: `Bearer ${run.grant.token}` } }),
      await app.request(url, { headers: { Cookie: `physalis_session=${run.grant.token}` } }),
      await app.request(url, { method: 'POST', headers: { ...headers, Authorization: `Bearer ${run.grant.token}` } }),
      await app.request(url, { method: 'POST', headers: { ...headers, Cookie: `physalis_session=${run.grant.token}` } }),
    ];

    expect(responses.map((response) => response.status)).toEqual([401, 401, 401, 401]);
    expect(await workspaceSnapshot(testDb.db, aurora.id)).toEqual(snapshot);
    expect((await taskState(testDb.db, aurora.id, run.a.id)).archivedAt).toBeNull();
  });
});

describe('[api:undo-cross-workspace] undo across workspaces', () => {
  it('[api:undo-cross-workspace] workspace the person is not a member of gives 404 workspace on the preview and on the application, and nothing changes in it', async () => {
    const snapshot = await workspaceSnapshot(testDb.db, stranger.workspaceId);

    const preview = await previewOf({ id: stranger.workspaceId }, strangerSessionId);
    const apply = await applyOf({ id: stranger.workspaceId }, strangerSessionId);

    for (const response of [preview, apply]) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'workspace' });
    }
    expect(await workspaceSnapshot(testDb.db, stranger.workspaceId)).toEqual(snapshot);
    expect(await undoActivity(testDb.db, stranger.workspaceId)).toEqual([]);
  });

  it('[api:undo-cross-workspace] session from another workspace, through the person’s workspace, gives 404 agent_session, and its tasks stay intact', async () => {
    const run = await importation(breeze, 11);
    await endViaApi(breeze, run.sessionId);
    const snapshot = await workspaceSnapshot(testDb.db, breeze.id);

    const preview = await previewOf(aurora, run.sessionId);
    const apply = await applyOf(aurora, run.sessionId);
    const strangerPreview = await previewOf(aurora, strangerSessionId);

    for (const response of [preview, apply, strangerPreview]) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'agent_session' });
    }
    expect(await workspaceSnapshot(testDb.db, breeze.id)).toEqual(snapshot);
    expect((await taskState(testDb.db, breeze.id, run.a.id)).archivedAt).toBeNull();
    expect(await undoActivity(testDb.db, breeze.id)).toEqual([]);
  });

  it('[api:undo-cross-workspace] session that does not exist gives 404 agent_session, the same as one from another workspace, even with the same key', async () => {
    const missing = '019a0000-0000-7000-8000-00000000fff2';

    const preview = await previewOf(aurora, missing);
    const apply = await applyOf(aurora, missing, 'key-session-ghost');
    const sameKeyOtherWorkspace = await applyOf(aurora, strangerSessionId, 'key-session-ghost');

    for (const response of [preview, apply, sameKeyOtherWorkspace]) {
      expect(response.status).toBe(404);
      expect((await errorOf(response)).details).toEqual({ resource: 'agent_session' });
    }
  });
});
