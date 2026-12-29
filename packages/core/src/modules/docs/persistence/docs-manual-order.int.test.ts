import { DocLocation } from '@physalis/contracts';
import { createCoreFixture, domainErrorOf, grantAgentSession, openTestDb, type CoreFixture, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb();
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the manual order of docs');
});

const key = () => randomUUID();

async function docsIn(location: DocLocation, titles: readonly string[]) {
  const ids: string[] = [];
  for (const title of titles) ids.push((await core.createDoc(fx.ctx, { title, location }, key())).response.id);
  return ids;
}

async function allPages(location: { listId: string } | { spaceId: string }, limit: number, ctx: { workspaceId: string; actorId: string } = fx.ctx) {
  const pages: string[][] = [];
  let cursor: string | undefined;
  do {
    const page = await core.listDocsInState(ctx, { ...location, limit, ...(cursor === undefined ? {} : { cursor }) }, 'active', 'manual');
    pages.push(page.items.map((item) => item.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pages;
}

describe('[core:docs-manual-order-listing] the docs of a place in the manual order', () => {
  it('[core:docs-manual-order-listing] by position and id across pages, also with repeated positions; the recent order and its cursor stay as they were', async () => {
    const location = DocLocation.parse({ kind: 'list', id: fx.listId });
    const ids = await docsIn(location, ['One', 'Two', 'Three', 'Four', 'Five']);
    await core.moveDoc(fx.ctx, ids[4] ?? '', { location, beforeDocId: null, afterDocId: ids[0] ?? null }, key());
    const expected = [ids[4], ids[0], ids[1], ids[2], ids[3]];
    expect((await allPages({ listId: fx.listId }, 2)).flat()).toEqual(expected);
    expect(await allPages({ listId: fx.listId }, 2)).toHaveLength(3);

    await testDb.pool.query(`UPDATE docs SET position = (SELECT position FROM docs WHERE item_id = $1) WHERE item_id = $2`, [ids[1], ids[2]]);
    const tied = [ids[1], ids[2]].sort();
    const listed = (await allPages({ listId: fx.listId }, 1)).flat();
    expect(listed).toHaveLength(5);
    expect(new Set(listed).size).toBe(5);
    expect(listed.slice(2, 4)).toEqual(tied);

    const recent = await core.listDocs(fx.ctx, { listId: fx.listId, limit: 2 });
    expect(recent.items).toHaveLength(2);
    const next = await core.listDocs(fx.ctx, { listId: fx.listId, limit: 2, cursor: recent.nextCursor ?? undefined });
    expect(next.items.map((item) => item.id)).not.toContain(recent.items[0]?.id);
    expect(await domainErrorOf(core.listDocsInState(fx.ctx, { listId: fx.listId, cursor: recent.nextCursor ?? undefined }, 'active', 'manual'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
  });

  it('[core:docs-manual-order-listing] with no location, or with another state, it is validation on order', async () => {
    expect(await domainErrorOf(core.listDocsInState(fx.ctx, {}, 'active', 'manual'))).toEqual({ kind: 'validation', issues: [{ path: ['order'], code: 'order_requires_location' }] });
    expect(await domainErrorOf(core.listDocsInState(fx.ctx, { listId: fx.listId }, 'archived', 'manual'))).toEqual({ kind: 'validation', issues: [{ path: ['order'], code: 'order_requires_active' }] });
  });

  it('[core:docs-manual-order-listing] moving a doc between the pages neither skips nor repeats the others', async () => {
    const location = DocLocation.parse({ kind: 'list', id: fx.listId });
    const ids = await docsIn(location, ['A', 'B', 'C', 'D', 'E', 'F']);
    const first = await core.listDocsInState(fx.ctx, { listId: fx.listId, limit: 3 }, 'active', 'manual');
    expect(first.items.map((item) => item.id)).toEqual(ids.slice(0, 3));
    await core.moveDoc(fx.ctx, ids[4] ?? '', { location, beforeDocId: null, afterDocId: ids[0] ?? null }, key());
    const second = await core.listDocsInState(fx.ctx, { listId: fx.listId, limit: 3, cursor: first.nextCursor ?? undefined }, 'active', 'manual');
    expect(second.items.map((item) => item.id)).toEqual([ids[3], ids[5]]);
  });

  it('[core:docs-manual-order-listing] the token root and the "Local only" space hold as in the recent order: a full page and the right cursor inside, not_found outside', async () => {
    const folder = (await core.createFolder(fx.ctx, { spaceId: fx.spaceId, name: 'Root' }, key())).response.id;
    const outside = await docsIn(DocLocation.parse({ kind: 'space', id: fx.spaceId }), ['Outside 1', 'Outside 2']);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId, root: { kind: 'folder', id: folder } });
    const inside = await docsIn(DocLocation.parse({ kind: 'folder', id: folder }), ['Inside 1', 'Inside 2', 'Inside 3']);
    expect((await allPages({ spaceId: fx.spaceId }, 2)).flat()).toEqual(outside);
    expect(await domainErrorOf(allPages({ spaceId: fx.spaceId }, 2, grant.ctx))).toEqual({ kind: 'not_found', resource: 'space' });
    const page = await core.listDocsInState(grant.ctx, { folderId: folder, limit: 2 }, 'active', 'manual');
    expect(page.items.map((item) => item.id)).toEqual(inside.slice(0, 2));
    expect(page.nextCursor).not.toBeNull();
    await core.setSpaceAiPolicy(fx.ctx, fx.spaceId, { aiPolicy: 'local_only' }, key());
    expect(await domainErrorOf(core.listDocsInState(grant.ctx, { folderId: folder }, 'active', 'manual'))).toEqual({ kind: 'not_found', resource: 'folder' });
  });
});
