import {
  ActorId,
  CreateDocResponse,
  DOC_EDITOR_SCHEMA_VERSION,
  DocId,
  DocRestoreOutcome,
  DocVersionOutput,
  ErrorResponse,
  ListDocVersionsOutput,
  RestoreDocVersionResponse,
  WorkspaceId,
} from '@physalis/contracts';
import { openCollabStore, openCore, type ApiCore, type CollabStore, type OpenedCore } from '@physalis/core';
import { collabStoreInput, openTestDb, operationContent, seedSynthetic, TEST_SERIALIZER_VERSION, TEST_USER_PASSWORD, versionContent, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const MARK = '[api:doc-versions-over-http]';
const clock = movableClock(new Date());

let testDb: TestDb;
let opened: OpenedCore;
let collab: CollabStore;
let token: string;
let aurora: SeededWorkspace;
let spaceId: string;

function appWith(core: ApiCore = opened.core) {
  const app = createApp({ core, ai: TEST_AI, clock, config: { ...TEST_CONFIG, validateResponses: true }, logger: memoryLogger().logger });
  return { app, api: createClient(app, token) };
}

beforeAll(async () => {
  testDb = await openTestDb({ max: 10 });
  opened = openCore(testDb.connectionString);
  collab = openCollabStore(testDb.connectionString);
  token = await loginOverHttp(appWith().app, 'dev@physalis.local', TEST_USER_PASSWORD);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  const [space] = (await opened.core.getHierarchy({ workspaceId: aurora.id, actorId: aurora.userActorId })).spaces;
  if (space === undefined) throw new Error('seed without a space');
  spaceId = space.id;
});

afterAll(async () => {
  await collab.close();
  await opened.close();
  await testDb.dispose();
});

const key = () => randomUUID();
const base = () => `/workspaces/${aurora.id}`;

async function versionedDoc(first = 'A.', second = 'A.\n\nB.') {
  const { api } = appWith();
  const created = CreateDocResponse.parse(await (await api.post(`${base()}/docs`, key(), { title: 'Doc with history', location: { kind: 'space', id: spaceId }, contentMd: first })).json());
  const docKey = { workspaceId: WorkspaceId.parse(aurora.id), docItemId: DocId.parse(created.id) };
  await collab.storeBaseline({ ...docKey, ...versionContent(first), schemaVersion: DOC_EDITOR_SCHEMA_VERSION, serializerVersion: TEST_SERIALIZER_VERSION });
  await write(docKey, second);
  return { ...created, key: docKey };
}

function write(docKey: { workspaceId: WorkspaceId; docItemId: DocId }, markdown: string) {
  return collab.store(
    collabStoreInput({ ...docKey, state: new Uint8Array(randomBytes(16)), projectionMd: markdown, appliedOperationIds: [], schemaVersion: DOC_EDITOR_SCHEMA_VERSION, authors: [ActorId.parse(aurora.userActorId)] }),
  );
}

async function list(ref: string) {
  const response = await appWith().api.get(`${base()}/docs/${ref}/versions`);
  expect(response.status).toBe(200);
  return ListDocVersionsOutput.parse(await response.json());
}

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe(`${MARK} the four routes of the history over HTTP`, () => {
  it(`${MARK} the list, the version with both comparisons, the restore (operation and activity) and how it ended`, async () => {
    const doc = await versionedDoc();
    const { api } = appWith();
    const page = await list(doc.ref);
    expect(page.items.map((item) => [item.seq, item.via, item.current])).toEqual([
      [2, 'editor', true],
      [1, 'baseline', false],
    ]);
    const [current, first] = page.items;
    if (current === undefined || first === undefined) throw new Error('missing versions');

    const previous = DocVersionOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}/versions/${current.id}`)).json());
    expect(previous).toMatchObject({ compare: 'previous', comparedWith: first.id, contentMd: 'A.\n\nB.' });
    const compared = DocVersionOutput.parse(await (await api.get(`${base()}/docs/${doc.id}/versions/${first.id}?compare=current`)).json());
    expect(compared.hunks).toMatchObject([{ kind: 'added', before: [], after: [{ markdown: 'B.' }] }]);

    const idempotencyKey = key();
    const restored = await api.post(`${base()}/docs/${doc.ref}/versions/${first.id}/restore`, idempotencyKey, { baseVersionId: current.id });
    expect(restored.status).toBe(200);
    const { operationId } = RestoreDocVersionResponse.parse(await restored.json());
    const replayed = await api.post(`${base()}/docs/${doc.ref}/versions/${first.id}/restore`, idempotencyKey, { baseVersionId: current.id });
    expect(replayed.headers.get('Idempotency-Replayed')).toBe('true');
    const reused = await api.post(`${base()}/docs/${doc.ref}/versions/${first.id}/restore`, idempotencyKey, { baseVersionId: current.id, hunks: [compared.hunks[0]?.id ?? ''] });
    expect([reused.status, (await errorOf(reused)).details]).toEqual([409, { reason: 'idempotency' }]);

    const { rows: operations } = await testDb.pool.query<{ kind: string; actor_id: string }>('SELECT kind, actor_id FROM doc_operations WHERE id = $1', [operationId]);
    expect(operations).toEqual([{ kind: 'restore', actor_id: aurora.userActorId }]);
    const { rows: entries } = await testDb.pool.query<{ operation: string }>("SELECT operation FROM activity WHERE item_id = $1 AND operation = 'restore_doc_version'", [doc.id]);
    expect(entries).toHaveLength(1);

    const pending = DocRestoreOutcome.parse(await (await api.get(`${base()}/docs/${doc.ref}/restores/${operationId}`)).json());
    expect(pending.state).toBe('pending');
    await collab.store(
      collabStoreInput({
        ...doc.key,
        state: new Uint8Array(randomBytes(16)),
        projectionMd: 'A.',
        appliedOperationIds: [operationId],
        schemaVersion: DOC_EDITOR_SCHEMA_VERSION,
        operationContents: [operationContent(operationId, 'A.\n\nB.', 'A.')],
      }),
    );
    const applied = DocRestoreOutcome.parse(await (await api.get(`${base()}/docs/${doc.ref}/restores/${operationId}`)).json());
    expect(applied).toMatchObject({ state: 'applied', previousVersionId: current.id });
    expect((await list(doc.ref)).items[0]).toMatchObject({ via: 'restore', origin: { kind: 'restore', versionId: first.id, seq: 1 } });
  });

  it(`${MARK} the limit cuts the page and the cursor goes on with another limit; a limit outside 1 to 50 is 422`, async () => {
    const doc = await versionedDoc('A.', 'A.\n\nB.');
    await write(doc.key, 'A.\n\nB.\n\nC.');
    const { api } = appWith();
    const first = ListDocVersionsOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}/versions?limit=1`)).json());
    expect(first.items.map((item) => item.seq)).toEqual([2]);
    expect(first.nextCursor).not.toBeNull();
    const rest = ListDocVersionsOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}/versions?limit=50&cursor=${encodeURIComponent(first.nextCursor ?? '')}`)).json());
    expect(rest.items.map((item) => item.seq)).toEqual([1]);
    expect(rest.nextCursor).toBeNull();
    const refused = await api.get(`${base()}/docs/${doc.ref}/versions?limit=51`);
    expect([refused.status, (await errorOf(refused)).code]).toEqual([422, 'validation']);
  });

  it(`${MARK} 409 for a moved base, a base of another doc and a passage no longer there; 422 for unchanged, a p: passage, a bad id, a bad cursor and a bad compare`, async () => {
    const doc = await versionedDoc();
    const other = await versionedDoc('X.', 'X.\n\nY.');
    const { api } = appWith();
    const [current, first] = (await list(doc.ref)).items;
    if (current === undefined || first === undefined) throw new Error('missing versions');
    const otherCurrent = (await list(other.ref)).current ?? '';
    const restoreUrl = (version: string) => `${base()}/docs/${doc.ref}/versions/${version}/restore`;

    const moved = await api.post(restoreUrl(first.id), key(), { baseVersionId: first.id });
    const foreignBase = await api.post(restoreUrl(first.id), key(), { baseVersionId: otherCurrent });
    const gone = await api.post(restoreUrl(first.id), key(), { baseVersionId: current.id, hunks: ['c:0123456789abcdef'] });
    for (const response of [moved, foreignBase, gone]) expect([response.status, (await errorOf(response)).details]).toEqual([409, { reason: 'revision' }]);

    const unchanged = await api.post(restoreUrl(current.id), key(), { baseVersionId: current.id });
    expect([unchanged.status, (await errorOf(unchanged)).details]).toEqual([422, { issues: [{ path: ['versionId'], code: 'unchanged' }] }]);
    expect((await api.post(restoreUrl(first.id), key(), { baseVersionId: current.id, hunks: ['p:0123456789abcdef'] })).status).toBe(422);
    expect((await api.post(restoreUrl('nothing'), key(), { baseVersionId: current.id })).status).toBe(422);
    expect((await api.get(`${base()}/docs/${doc.ref}/versions?cursor=abc`)).status).toBe(422);
    expect((await api.get(`${base()}/docs/${doc.ref}/versions/${first.id}?compare=everything`)).status).toBe(422);
    const { rows } = await testDb.pool.query('SELECT 1 FROM doc_operations WHERE doc_item_id = $1', [doc.id]);
    expect(rows).toEqual([]);
  });

  it(`${MARK} 404: the version of another doc, the doc archived, an edit or another doc's restore as the outcome`, async () => {
    const doc = await versionedDoc();
    const other = await versionedDoc('X.', 'X.\n\nY.');
    const { api } = appWith();
    const [otherCurrent, otherFirst] = (await list(other.ref)).items;
    if (otherCurrent === undefined || otherFirst === undefined) throw new Error('missing versions');
    expect((await api.get(`${base()}/docs/${doc.ref}/versions/${otherFirst.id}`)).status).toBe(404);
    const foreignVersion = await api.post(`${base()}/docs/${doc.ref}/versions/${otherFirst.id}/restore`, key(), { baseVersionId: (await list(doc.ref)).current ?? '' });
    expect([foreignVersion.status, (await errorOf(foreignVersion)).details]).toEqual([404, { resource: 'doc' }]);

    const otherRestore = RestoreDocVersionResponse.parse(await (await api.post(`${base()}/docs/${other.ref}/versions/${otherFirst.id}/restore`, key(), { baseVersionId: otherCurrent.id })).json());
    expect((await api.get(`${base()}/docs/${doc.ref}/restores/${otherRestore.operationId}`)).status).toBe(404);
    const grant = await opened.core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: ['docs:write'], places: [{ kind: 'workspace' }] }, key(), clock.now());
    const agentId = grant.response.connection.agent.id;
    const edit = await opened.core.editDoc({ workspaceId: aurora.id, actorId: agentId, tokenId: grant.response.connection.id }, doc.ref, { edits: [{ oldText: 'A.', newText: 'Z.' }] }, key());
    expect((await api.get(`${base()}/docs/${doc.ref}/restores/${edit.response.operationId}`)).status).toBe(404);

    await opened.core.archiveDoc({ workspaceId: aurora.id, actorId: aurora.userActorId }, doc.id, key());
    expect((await api.get(`${base()}/docs/${doc.ref}/versions`)).status).toBe(404);
  });

  it(`${MARK} the agent reads the history but gets 403 on the restore, writing nothing; the MCP token gets 401`, async () => {
    const doc = await versionedDoc();
    const [current, first] = (await list(doc.ref)).items;
    if (current === undefined || first === undefined) throw new Error('missing versions');
    const asAgent: ApiCore = { ...opened.core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    const { api } = appWith(asAgent);
    expect((await api.get(`${base()}/docs/${doc.ref}/versions`)).status).toBe(200);
    expect((await api.post(`${base()}/docs/${doc.ref}/versions/${first.id}/restore`, key(), { baseVersionId: current.id })).status).toBe(403);
    const { rows } = await testDb.pool.query('SELECT 1 FROM doc_operations WHERE doc_item_id = $1', [doc.id]);
    expect(rows).toEqual([]);

    const mcpToken = (await opened.core.createConnection({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, key(), clock.now())).response;
    if (!('token' in mcpToken)) throw new Error('no token');
    const { app } = appWith();
    const headers = { Authorization: `Bearer ${mcpToken.token}` };
    expect((await app.request(`${base()}/docs/${doc.ref}/versions`, { headers })).status).toBe(401);
    expect((await app.request(`${base()}/docs/${doc.ref}/versions/${first.id}`, { headers })).status).toBe(401);
  });
});
