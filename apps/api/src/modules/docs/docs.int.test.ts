import { CreateDocResponse, DocOutput, ErrorResponse, HierarchyOutput, ListDocsOutput, RenameDocResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, grantAgentSession, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-15T12:00:00.000Z'));
const logs = memoryLogger();

let testDb: TestDb;
let app: ContractApp;
let api: ReturnType<typeof createClient>;
let aurora: SeededWorkspace;
let core: ReturnType<typeof createCore>;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createApp({ core, ai: TEST_AI, clock, config: { ...TEST_CONFIG, validateResponses: true }, logger: logs.logger });
  api = createClient(app, await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD));
  [aurora] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = () => `/workspaces/${aurora.id}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

const TITLE = 'Confidential title Zephyrus of the doc';
const TEXT = 'Text confidential Quetzal of the doc.';
const NEW_TITLE = 'Brand new title confidential Aurora';

describe('[api:docs-lifecycle] docs over HTTP, against the real core', () => {
  it('[api:docs-lifecycle] create, repeat the key, list, read by ref and by id, rename, repeat the rename and find the doc in the hierarchy', async () => {
    const [space] = (await core.getHierarchy({ workspaceId: aurora.id, actorId: aurora.userActorId })).spaces;
    if (space === undefined) throw new Error('seed without a space');
    const body = { title: `  ${TITLE} `, location: { kind: 'space', id: space.id }, contentMd: `# Beginning\n\n${TEXT}` };

    const created = await api.post(`${base()}/docs`, 'create-1', body);
    expect(created.status).toBe(201);
    const doc = CreateDocResponse.parse(await created.json());
    expect(doc.ref).toMatch(/^DOC-\d+$/);
    expect(doc.revision).toBe(1);
    const replay = await api.post(`${base()}/docs`, 'create-1', body);
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(CreateDocResponse.parse(await replay.json())).toEqual(doc);

    const listed = ListDocsOutput.parse(await (await api.get(`${base()}/docs`)).json());
    expect(listed.items.map((item) => item.id)).toEqual([doc.id]);
    expect(listed.items[0]).toMatchObject({ title: TITLE, location: { kind: 'space', id: space.id }, excerpt: `Beginning ${TEXT}`, wordCount: 7, revision: 1 });
    expect(listed.items[0]).not.toHaveProperty('contentMd');
    expect(ListDocsOutput.parse(await (await api.get(`${base()}/docs?spaceId=${space.id}&limit=1`)).json()).items).toHaveLength(1);

    const byRef = DocOutput.parse(await (await api.get(`${base()}/docs/${doc.ref.toLowerCase()}`)).json());
    const byId = DocOutput.parse(await (await api.get(`${base()}/docs/${doc.id}`)).json());
    expect(byRef).toEqual(byId);
    expect(byRef).toMatchObject({ contentMd: `# Beginning\n\n${TEXT}`, createdByActorId: aurora.userActorId, updatedByActorId: aurora.userActorId });

    const renamed = await api.patch(`${base()}/docs/${doc.ref}`, 'rename-1', { title: NEW_TITLE });
    expect(renamed.status).toBe(200);
    expect(RenameDocResponse.parse(await renamed.json())).toEqual({ id: doc.id, ref: doc.ref, title: NEW_TITLE, revision: 2 });
    const renameReplay = await api.patch(`${base()}/docs/${doc.ref}`, 'rename-1', { title: NEW_TITLE });
    expect(renameReplay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(DocOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}`)).json())).toMatchObject({ title: NEW_TITLE, revision: 2, contentMd: byRef.contentMd });

    const hierarchy = HierarchyOutput.parse(await (await api.get(`${base()}/hierarchy`)).json());
    expect(hierarchy.spaces.find((item) => item.id === space.id)?.docs).toEqual([{ id: doc.id, ref: doc.ref, title: NEW_TITLE }]);
  });

  it('[api:docs-lifecycle] the errors: invalid title 422, location that does not exist 404, ref that does not exist 404, malformed ref 422, key from another request 409, no key 422', async () => {
    const first = (await core.getHierarchy({ workspaceId: aurora.id, actorId: aurora.userActorId })).spaces[0];
    if (first === undefined) throw new Error('seed without a space');
    const location = { kind: 'space', id: first.id };

    expect((await api.post(`${base()}/docs`, 'error-1', { title: '  ', location })).status).toBe(422);
    const noLocation = await api.post(`${base()}/docs`, 'error-2', { title: 'x', location: { kind: 'list', id: randomUUID() } });
    expect(noLocation.status).toBe(404);
    expect((await errorOf(noLocation)).details).toEqual({ resource: 'list' });
    const missing = await api.get(`${base()}/docs/DOC-9999`);
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).details).toEqual({ resource: 'doc' });
    const malformed = await api.get(`${base()}/docs/nothing`);
    expect(malformed.status).toBe(422);
    expect((await errorOf(malformed)).details?.issues).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    expect((await api.patch(`${base()}/docs/DOC-9999`, 'error-3', { title: 'x' })).status).toBe(404);

    expect((await api.post(`${base()}/docs`, 'error-4', { title: 'One', location })).status).toBe(201);
    const conflict = await api.post(`${base()}/docs`, 'error-4', { title: 'Another', location });
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).details).toEqual({ reason: 'idempotency' });
    expect((await api.post(`${base()}/docs`, undefined, { title: 'No key', location })).status).toBe(422);
    expect((await api.get(`${base()}/docs?spaceId=${first.id}&listId=${randomUUID()}`)).status).toBe(422);
  });

  it('[api:docs-lifecycle] a doc from another workspace gives 404, and the agent is refused by the core on both writes', async () => {
    const stranger = await createCoreFixture(testDb.db, 'Foreign workspace');
    const foreign = (await core.createDoc(stranger.ctx, { title: 'Foreign doc', location: { kind: 'space', id: stranger.spaceId } }, 'foreign-1')).response;

    expect((await api.get(`${base()}/docs/${foreign.id}`)).status).toBe(404);
    expect((await api.patch(`${base()}/docs/${foreign.id}`, 'foreign-2', { title: 'Invaded' })).status).toBe(404);
    expect((await api.get(`/workspaces/${stranger.workspaceId}/docs`)).status).toBe(404);

    const grant = await grantAgentSession(testDb.db, { ctx: stranger.ctx, agentActorId: stranger.agentActorId });
    await expect(core.createDoc(grant.ctx, { title: 'Of the agent', location: { kind: 'space', id: stranger.spaceId } }, 'agent-1')).rejects.toMatchObject({ error: { kind: 'forbidden' } });
    await expect(core.renameDoc(grant.ctx, foreign.id, { title: 'Of the agent' }, 'agent-2')).rejects.toMatchObject({ error: { kind: 'forbidden' } });
  });

  it('[api:docs-lifecycle] the title and the text do not appear in any log line', () => {
    const text = logs.text();

    expect(logs.lines.length).toBeGreaterThan(0);
    for (const secret of ['confidential', 'Zephyrus', 'Quetzal', 'Aurora', 'Beginning']) expect(text).not.toContain(secret);
    expect(logs.parsed().some((line) => JSON.stringify(line).includes('/docs'))).toBe(true);
  });
});
