import { CreateDocResponse, DocOutput, ErrorResponse, HierarchyOutput, ListArchivedDocsOutput, ListDocsOutput, RestoreDocResponse } from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { createCoreFixture, openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-20T12:00:00.000Z'));
const logs = memoryLogger();

let testDb: TestDb;
let app: ContractApp;
let api: ReturnType<typeof createClient>;
let token: string;
let aurora: SeededWorkspace;
let core: ReturnType<typeof createCore>;
let spaceId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  app = createApp({ core, ai: TEST_AI, clock, config: { ...TEST_CONFIG, validateResponses: true }, logger: logs.logger });
  token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(app, token);
  [aurora] = (await seedSynthetic(testDb)).workspaces;
  const [space] = (await core.getHierarchy({ workspaceId: aurora.id, actorId: aurora.userActorId })).spaces;
  if (space === undefined) throw new Error('seed without a space');
  spaceId = space.id;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string = aurora.id) => `/workspaces/${workspaceId}`;
let count = 0;
const nextKey = () => `archived-${String((count += 1))}`;

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

function restore(doc: string, key: string, workspaceId: string = aurora.id): Promise<Response> {
  return Promise.resolve(app.request(`${base(workspaceId)}/docs/${doc}/restore`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key } }));
}

async function createDoc(title: string, contentMd = '', location: { kind: string; id: string } = { kind: 'space', id: spaceId }) {
  const response = await api.post(`${base()}/docs`, nextKey(), { title, location, contentMd });
  expect(response.status).toBe(201);
  return CreateDocResponse.parse(await response.json());
}

const archiveDirectly = (ids: readonly string[]) => testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = ANY($1::uuid[])', [ids]);

async function archivedPage(query = ''): Promise<ListArchivedDocsOutput> {
  const response = await api.get(`${base()}/archived-docs${query}`);
  expect(response.status).toBe(200);
  return ListArchivedDocsOutput.parse(await response.json());
}

const TITLE = 'Confidential title Zephyrus of the archived doc';
const TEXT = 'Text confidential Quetzal of the archived doc.';

describe('[api:archived-docs] restoring an archived doc and listing the archived ones over HTTP, with the real core', () => {
  it('[api:archived-docs] archived, the doc gives 404 on /docs/{ref}; restoring gives 200 with the new revision, repeating returns the same one with Idempotency-Replayed, and the doc comes back with its text', async () => {
    const doc = await createDoc(TITLE, `# Beginning\n\n${TEXT}`);
    expect((await api.get(`${base()}/docs/${doc.ref}`)).status).toBe(200);
    await archiveDirectly([doc.id]);
    const hidden = await api.get(`${base()}/docs/${doc.ref}`);
    expect(hidden.status).toBe(404);
    expect((await errorOf(hidden)).details).toEqual({ resource: 'doc' });
    expect(ListDocsOutput.parse(await (await api.get(`${base()}/docs`)).json()).items.map((item) => item.id)).not.toContain(doc.id);
    expect((await archivedPage()).items.map((item) => item.id)).toContain(doc.id);

    const restored = await restore(doc.ref.toLowerCase(), 'restore-http');
    const replay = await restore(doc.ref.toLowerCase(), 'restore-http');

    expect(restored.status).toBe(200);
    expect(restored.headers.get('Idempotency-Replayed')).toBeNull();
    expect(RestoreDocResponse.parse(await restored.json())).toEqual({ id: doc.id, ref: doc.ref, revision: 2 });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(RestoreDocResponse.parse(await replay.json())).toEqual({ id: doc.id, ref: doc.ref, revision: 2 });
    const opened = DocOutput.parse(await (await api.get(`${base()}/docs/${doc.ref}`)).json());
    expect(opened).toMatchObject({ id: doc.id, title: TITLE, contentMd: `# Beginning\n\n${TEXT}`, revision: 2 });
    expect(ListDocsOutput.parse(await (await api.get(`${base()}/docs`)).json()).items.map((item) => item.id)).toContain(doc.id);
    expect((await archivedPage()).items.map((item) => item.id)).not.toContain(doc.id);
    const hierarchy = HierarchyOutput.parse(await (await api.get(`${base()}/hierarchy`)).json());
    expect(hierarchy.spaces.find((item) => item.id === spaceId)?.docs.map((node) => node.id)).toContain(doc.id);
    for (const secret of ['Zephyrus', 'Quetzal', 'confidential']) expect(logs.text()).not.toContain(secret);
  });

  it('[api:archived-docs] restoring: a doc from another workspace and a doc that does not exist give 404 for doc, another workspace on the path gives 404 for workspace, and a key from another request gives 409', async () => {
    const stranger = await createCoreFixture(testDb.db, "Someone else's workspace");
    const foreign = (await core.createDoc(stranger.ctx, { title: 'Outsider', location: { kind: 'space', id: stranger.spaceId } }, randomUUID())).response;
    await archiveDirectly([foreign.id]);
    const mine = await createDoc('My archived one');
    const other = await createDoc('Another archived');
    await archiveDirectly([mine.id, other.id]);

    const byForeignId = await restore(foreign.id, nextKey());
    const missing = await restore('DOC-9999', nextKey());
    const noWorkspace = await restore(mine.ref, nextKey(), stranger.workspaceId);
    expect([byForeignId.status, missing.status, noWorkspace.status]).toEqual([404, 404, 404]);
    expect((await errorOf(byForeignId)).details).toEqual({ resource: 'doc' });
    expect((await errorOf(missing)).details).toEqual({ resource: 'doc' });
    expect((await errorOf(noWorkspace)).details).toEqual({ resource: 'workspace' });

    expect((await restore(mine.ref, 'same-key')).status).toBe(200);
    const conflict = await restore(other.ref, 'same-key');
    expect(conflict.status).toBe(409);
    expect((await errorOf(conflict)).details).toEqual({ reason: 'idempotency' });
    const stillArchived = await archivedPage();
    expect(stillArchived.items.map((item) => item.id)).toContain(other.id);
    expect(stillArchived.items.map((item) => item.id)).not.toContain(foreign.id);
  });

  it('[api:archived-docs] restoring: 422 not_archived for the active doc, location_archived for the archived location and invalid_locator for text that is not a ref; without a key, 422 on the header', async () => {
    const active = await createDoc('Active');
    const archivedSpace = (await core.createSpace({ workspaceId: aurora.id, actorId: aurora.userActorId }, { name: `Space to archive ${randomUUID().slice(0, 8)}` }, randomUUID())).response.id;
    const inside = await createDoc('In an archived space', '', { kind: 'space', id: archivedSpace });
    await archiveDirectly([inside.id]);
    await testDb.pool.query('UPDATE spaces SET archived_at = now() WHERE id = $1', [archivedSpace]);

    const notArchived = await restore(active.ref, nextKey());
    const hidden = await restore(inside.ref, nextKey());
    const bad = await restore('nothing', nextKey());
    const noKey = await app.request(`${base()}/docs/${active.ref}/restore`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });

    for (const response of [notArchived, hidden, bad, noKey]) expect(response.status).toBe(422);
    expect((await errorOf(notArchived)).details?.issues).toEqual([{ path: ['doc'], code: 'not_archived' }]);
    expect((await errorOf(hidden)).details?.issues).toEqual([{ path: ['doc'], code: 'location_archived' }]);
    expect((await errorOf(bad)).details?.issues).toEqual([{ path: ['doc'], code: 'invalid_locator' }]);
    expect((await errorOf(noKey)).details?.issues).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
    expect((await api.get(`${base()}/docs/${active.ref}`)).status).toBe(200);
    expect((await archivedPage()).items.map((item) => item.id)).toContain(inside.id);
  });

  it('[api:archived-docs] the list paginates by cursor, searches by q (title without accents and ref), shows the location and the total without the search, and refuses a cursor from another search', async () => {
    const before = (await archivedPage()).total;
    const first = await createDoc('Quarterly report');
    const second = await createDoc('Team café');
    const third = await createDoc('Expense spreadsheet');
    for (const doc of [first, second, third]) await archiveDirectly([doc.id]);

    const page = await archivedPage('?limit=2');
    const rest = await archivedPage(`?limit=2&cursor=${encodeURIComponent(page.nextCursor ?? '')}`);
    const searched = await archivedPage('?q=CAFE');
    const byRef = await archivedPage(`?q=${first.ref.toLowerCase()}`);

    expect(page.items.map((item) => item.title)).toEqual(['Expense spreadsheet', 'Team café']);
    expect(page.items[0]).toMatchObject({ id: third.id, ref: third.ref, location: { kind: 'space', id: spaceId }, archivedByActorId: aurora.userActorId });
    expect(page.items[0]).not.toHaveProperty('contentMd');
    expect(page.total).toBe(before + 3);
    expect(rest.items[0]?.id).toBe(first.id);
    expect(searched.items.map((item) => item.title)).toEqual(['Team café']);
    expect(searched.total).toBe(before + 3);
    expect(byRef.items.map((item) => item.id)).toEqual([first.id]);
    const mismatch = await api.get(`${base()}/archived-docs?q=other&cursor=${encodeURIComponent(page.nextCursor ?? '')}`);
    expect(mismatch.status).toBe(422);
    expect((await errorOf(mismatch)).details?.issues).toEqual([{ path: ['cursor'], code: 'cursor_query_mismatch' }]);
    expect((await api.get(`${base()}/archived-docs?limit=0`)).status).toBe(422);
    expect((await api.get(`${base(randomUUID())}/archived-docs`)).status).toBe(404);
  });
});
