import { ArchiveDocToolOutput, DeleteDocToolOutput, DocLocation, ListDocsToolOutput, RestoreDocFromTrashToolOutput, RestoreDocToolOutput } from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { buildWorld, newAgentGrant, openTestDb, sessionUsage, type TestDb, type World } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { movableClock } from '../../../../test-kit/fake-core.ts';
import { connectClient, errorOf, startApi, structured, type RunningApi } from '../../../../test-kit/mcp-kit.ts';

const clock = movableClock(new Date());
const key = () => `lifecycle-doc-${randomUUID()}`;

let testDb: TestDb;
let core: ApiCore;
let api: RunningApi;
let world: World;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
  api = await startApi(core, clock);
  world = await buildWorld(testDb);
});

afterAll(async () => {
  await api.close();
  await testDb.dispose();
});

const newDoc = async (title: string, listId = world.listDirect) =>
  (await core.createDoc(world.fx.ctx, { title, location: DocLocation.parse({ kind: 'list', id: listId }), contentMd: 'Text.' }, key())).response;

describe('[api:mcp-doc-lifecycle] the doc lifecycle over MCP', () => {
  it('[api:mcp-doc-lifecycle] archives, lists in "Archived", restores, sends to the "Trash", lists it with the days left and restores it, with the two quotas', async () => {
    const doc = await newDoc('Minutes via MCP');
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now() });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      const archived = structured(await mcp.call('archive_doc', { ref: doc.ref, idempotencyKey: 'a-1' }), ArchiveDocToolOutput);
      expect(archived).toMatchObject({ id: doc.id, ref: doc.ref, revision: 2, state: 'archived', replayed: false });
      expect(archived.trace_id).toMatch(/^[0-9a-f]{32}$/);
      expect(structured(await mcp.call('archive_doc', { ref: doc.ref, idempotencyKey: 'a-1' }), ArchiveDocToolOutput).replayed).toBe(true);
      const inArchive = structured(await mcp.call('list_docs', { state: 'archived' }), ListDocsToolOutput);
      expect(typeof inArchive.items.find((item) => item.ref === doc.ref)?.archivedAt).toBe('string');
      expect(structured(await mcp.call('list_docs', {}), ListDocsToolOutput).items.some((item) => item.ref === doc.ref)).toBe(false);
      expect(structured(await mcp.call('restore_doc', { ref: doc.ref, idempotencyKey: 'a-2' }), RestoreDocToolOutput).state).toBe('active');
      expect(structured(await mcp.call('delete_doc', { ref: doc.ref, idempotencyKey: 'a-3' }), DeleteDocToolOutput).state).toBe('trash');
      const inTrash = structured(await mcp.call('list_docs', { state: 'trash' }), ListDocsToolOutput);
      const trashed = inTrash.items.find((item) => item.ref === doc.ref);
      expect(typeof trashed?.deletedAt).toBe('string');
      expect(trashed?.daysLeft).toBe(30);
      expect(errorOf(await mcp.call('get_item', { ref: doc.ref }))).toMatchObject({ code: 'not_found' });
      expect(structured(await mcp.call('restore_doc_from_trash', { ref: doc.ref, idempotencyKey: 'a-4' }), RestoreDocFromTrashToolOutput).state).toBe('active');
      expect((await sessionUsage(testDb.db, grant.sessionId)).used).toMatchObject({ archive_doc: 2, delete_doc: 2 });
      const tools = (await mcp.client.listTools()).tools.map((tool) => tool.name);
      expect(tools.filter((name) => /purge|delete_doc_permanently/.test(name))).toEqual([]);
    } finally {
      await mcp.close();
    }
  });

  it('[api:mcp-doc-lifecycle] outside the places it is not_found, without docs:archive it is forbidden with the scope, both writing nothing', async () => {
    const inside = await newDoc('Inside', world.listInFolder);
    const outside = await newDoc('Outside', world.listInOtherSpace);
    const { grant } = await newAgentGrant(testDb, world, { now: clock.now(), root: { kind: 'list', id: world.listInFolder }, scopes: ['docs:write'] });
    const mcp = await connectClient(api.mcpUrl, grant.token);
    try {
      expect(errorOf(await mcp.call('archive_doc', { ref: outside.ref, idempotencyKey: 'b-1' }))).toMatchObject({ code: 'not_found', details: { resource: 'doc' } });
      expect(errorOf(await mcp.call('delete_doc', { ref: inside.ref, idempotencyKey: 'b-2' }))).toMatchObject({ code: 'forbidden', details: { scope: 'docs:archive' } });
      expect(Object.values((await sessionUsage(testDb.db, grant.sessionId)).used).every((count) => count === 0)).toBe(true);
    } finally {
      await mcp.close();
    }
  });
});
