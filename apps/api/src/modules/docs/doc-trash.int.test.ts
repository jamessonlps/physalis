import {
  ArchiveDocResponse,
  CreateDocResponse,
  DeleteDocResponse,
  ErrorResponse,
  ListArchivedDocsOutput,
  ListTrashOutput,
  PurgeTrashedDocResponse,
  RestoreDocFromTrashResponse,
  RestoreDocResponse,
} from '@physalis/contracts';
import { createCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type TestDb } from '@physalis/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractApp } from '../../../test-kit/contract-kit.ts';
import { memoryLogger, movableClock, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';

const clock = movableClock(new Date('2026-11-27T12:00:00.000Z'));

let testDb: TestDb;
let app: ContractApp;
let api: ReturnType<typeof createClient>;
let token: string;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
let spaceId: string;

beforeAll(async () => {
  testDb = await openTestDb();
  const core = createCore(testDb.db);
  app = createApp({ core, ai: TEST_AI, clock, config: { ...TEST_CONFIG, validateResponses: true }, logger: memoryLogger().logger });
  token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(app, token);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
  const [space] = (await core.getHierarchy({ workspaceId: aurora.id, actorId: aurora.userActorId })).spaces;
  if (space === undefined) throw new Error('seed without a space');
  spaceId = space.id;
});

afterAll(async () => {
  await testDb.dispose();
});

const base = (workspaceId: string = aurora.id) => `/workspaces/${workspaceId}`;
let count = 0;
const nextKey = () => `trash-docs-${String((count += 1))}`;

function send(method: 'POST' | 'DELETE', path: string, key: string = nextKey()): Promise<Response> {
  return Promise.resolve(app.request(path, { method, headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': key } }));
}

async function createDoc(title: string) {
  const response = await api.post(`${base()}/docs`, nextKey(), { title, location: { kind: 'space', id: spaceId }, contentMd: `Text of ${title}` });
  expect(response.status).toBe(201);
  return CreateDocResponse.parse(await response.json());
}

async function trashPage(workspaceId: string = aurora.id): Promise<ListTrashOutput> {
  const response = await api.get(`${base(workspaceId)}/trash`);
  expect(response.status).toBe(200);
  return ListTrashOutput.parse(await response.json());
}

const docRefsIn = (page: ListTrashOutput) => page.items.flatMap((item) => (item.kind === 'doc' ? [item.doc.ref] : []));

describe('[api:doc-archive-trash] archive, trash, restore and delete for good a doc over HTTP', () => {
  it('[api:doc-archive-trash] archiving takes the doc out (404 on /docs/{ref}), puts it in the archived list, and restoring brings it back; the repeat comes with Idempotency-Replayed', async () => {
    const doc = await createDoc('Doc to archive');
    const archiveKey = nextKey();

    const archived = await send('POST', `${base()}/docs/${doc.ref}/archive`, archiveKey);
    expect(archived.status).toBe(200);
    expect(ArchiveDocResponse.parse(await archived.json())).toMatchObject({ id: doc.id, ref: doc.ref, revision: doc.revision + 1 });
    const again = await send('POST', `${base()}/docs/${doc.ref}/archive`, archiveKey);
    expect([again.status, again.headers.get('Idempotency-Replayed')]).toEqual([200, 'true']);
    const twice = await send('POST', `${base()}/docs/${doc.ref}/archive`);
    expect(twice.status).toBe(422);
    expect(ErrorResponse.parse(await twice.json()).error.details?.issues).toEqual([{ path: ['doc'], code: 'doc_archived' }]);

    expect((await api.get(`${base()}/docs/${doc.ref}`)).status).toBe(404);
    const list = ListArchivedDocsOutput.parse(await (await api.get(`${base()}/archived-docs`)).json());
    expect(list.items.map((item) => item.ref)).toContain(doc.ref);

    const restored = await send('POST', `${base()}/docs/${doc.ref}/restore`);
    expect(restored.status).toBe(200);
    expect(RestoreDocResponse.parse(await restored.json()).revision).toBe(doc.revision + 2);
    expect((await api.get(`${base()}/docs/${doc.ref}`)).status).toBe(200);
  });

  it('[api:doc-archive-trash] deleting sends the doc to the trash (with the doc in the list), restoring brings it back, and deleting for good erases it from the trash for good', async () => {
    const doc = await createDoc('Doc to Trash');

    const deleted = await send('DELETE', `${base()}/docs/${doc.id}`);
    expect(deleted.status).toBe(200);
    expect(DeleteDocResponse.parse(await deleted.json())).toMatchObject({ id: doc.id, revision: doc.revision + 1 });
    expect((await api.get(`${base()}/docs/${doc.ref}`)).status).toBe(404);
    const page = await trashPage();
    expect(page.items.find((item) => item.kind === 'doc' && item.doc.id === doc.id)).toMatchObject({
      kind: 'doc',
      doc: { ref: doc.ref, title: 'Doc to Trash' },
      daysLeft: 30,
      origin: { location: { kind: 'space', id: spaceId }, available: true },
      archived: false,
    });
    expect((await send('DELETE', `${base()}/docs/${doc.id}`)).status).toBe(404);

    const restored = await send('POST', `${base()}/docs/${doc.ref}/restore-from-trash`);
    expect(restored.status).toBe(200);
    expect(RestoreDocFromTrashResponse.parse(await restored.json())).toEqual({ id: doc.id, ref: doc.ref, revision: doc.revision + 2 });
    expect(docRefsIn(await trashPage())).not.toContain(doc.ref);
    const notInTrash = await send('POST', `${base()}/docs/${doc.ref}/restore-from-trash`);
    expect(ErrorResponse.parse(await notInTrash.json()).error.details?.issues).toEqual([{ path: ['doc'], code: 'not_in_trash' }]);

    expect((await send('DELETE', `${base()}/docs/${doc.ref}`)).status).toBe(200);
    const purged = await send('DELETE', `${base()}/trash/docs/${doc.ref}`);
    expect(purged.status).toBe(200);
    expect(PurgeTrashedDocResponse.parse(await purged.json())).toEqual({ id: doc.id, ref: doc.ref });
    expect(docRefsIn(await trashPage())).not.toContain(doc.ref);
    expect((await send('POST', `${base()}/docs/${doc.ref}/restore-from-trash`)).status).toBe(404);
    expect((await send('DELETE', `${base()}/trash/docs/${doc.ref}`)).status).toBe(404);
  });

  it('[api:doc-archive-trash] a doc of one workspace is not_found through the other, and the trash of the other does not show it', async () => {
    const doc = await createDoc('Doc of Aurora');
    await send('DELETE', `${base()}/docs/${doc.id}`);

    for (const [method, path] of [
      ['POST', `${base(breeze.id)}/docs/${doc.id}/archive`],
      ['DELETE', `${base(breeze.id)}/docs/${doc.id}`],
      ['POST', `${base(breeze.id)}/docs/${doc.id}/restore-from-trash`],
      ['DELETE', `${base(breeze.id)}/trash/docs/${doc.id}`],
    ] as const) {
      const response = await send(method, path);
      expect([path, response.status]).toEqual([path, 404]);
      expect(ErrorResponse.parse(await response.json()).error.details).toEqual({ resource: 'doc' });
    }
    expect(docRefsIn(await trashPage(breeze.id))).not.toContain(doc.ref);
    expect(docRefsIn(await trashPage())).toContain(doc.ref);
  });
});
