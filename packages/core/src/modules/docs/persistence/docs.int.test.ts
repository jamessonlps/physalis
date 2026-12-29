import { DOC_MAX_BYTES, type ExecutionContextInput } from '@physalis/contracts';
import { docs, items } from '@physalis/db';
import {
  createCoreFixture,
  createFolder,
  createList,
  createTaskViaCore,
  createUserActor,
  domainErrorOf,
  grantAgentSession,
  idempotencyEntries,
  insertDocRow,
  openTestDb,
  sessionUsage,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the docs');
});

const key = () => `doc-${randomUUID()}`;
const NOT_FOUND_DOC = { kind: 'not_found', resource: 'doc' };

async function newDoc(title: string, fields: { contentMd?: string; location?: Parameters<ApiCore['createDoc']>[1]['location']; ctx?: ExecutionContextInput } = {}) {
  const { response } = await core.createDoc(
    fields.ctx ?? fx.ctx,
    { title, location: fields.location ?? { kind: 'space', id: fx.spaceId }, ...(fields.contentMd === undefined ? {} : { contentMd: fields.contentMd }) },
    key(),
  );
  return response;
}

interface DocRows {
  readonly item: { id: string; ref: string; type: string; title: string; revision: number; author_actor_id: string };
  readonly doc: { projection_md: string; ydoc: Buffer | null; space_id: string | null; folder_id: string | null; list_id: string | null };
}

async function rowsOf(id: string): Promise<DocRows> {
  const item = await testDb.pool.query<DocRows['item']>('SELECT id, ref, type, title, revision, author_actor_id FROM items WHERE id = $1', [id]);
  const doc = await testDb.pool.query<DocRows['doc']>('SELECT projection_md, ydoc, space_id, folder_id, list_id FROM docs WHERE item_id = $1', [id]);
  const [itemRow] = item.rows;
  const [docRow] = doc.rows;
  if (itemRow === undefined || docRow === undefined) throw new Error('doc not found');
  return { item: itemRow, doc: docRow };
}

async function docActivity(workspaceId = fx.workspaceId) {
  const result = await testDb.pool.query<{ operation: string; item_id: string | null; before: unknown; after: unknown; revision: number | null; actor_id: string }>(
    `SELECT operation, item_id, before, after, revision, actor_id FROM activity WHERE workspace_id = $1 AND operation IN ('create_doc', 'rename_doc') ORDER BY created_at, id`,
    [workspaceId],
  );
  return result.rows;
}

async function docCounts(workspaceId = fx.workspaceId) {
  const result = await testDb.pool.query<{ items: string; docs: string; activity: string; keys: string; next: string | null }>(
    `SELECT (SELECT count(*) FROM items WHERE workspace_id = $1 AND type = 'doc') AS items,
            (SELECT count(*) FROM docs WHERE workspace_id = $1) AS docs,
            (SELECT count(*) FROM activity WHERE workspace_id = $1) AS activity,
            (SELECT count(*) FROM idempotency_keys WHERE workspace_id = $1) AS keys,
            (SELECT next_number FROM ref_counters WHERE workspace_id = $1 AND prefix = 'DOC') AS next`,
    [workspaceId],
  );
  return result.rows[0];
}

describe('[core:doc-create-and-read] create and read a doc', () => {
  it('[core:doc-create-and-read] creating writes the item (type doc, sequential ref, revision 1), the docs row (empty projection, null ydoc, location) and the activity, without the text', async () => {
    const first = await newDoc('First doc');
    const second = await newDoc('Second doc');

    expect([first.ref, second.ref]).toEqual(['DOC-1', 'DOC-2']);
    expect([first.revision, second.revision]).toEqual([1, 1]);
    const rows = await rowsOf(first.id);
    expect(rows.item).toMatchObject({ type: 'doc', ref: 'DOC-1', title: 'First doc', revision: 1, author_actor_id: fx.actorId });
    expect(rows.doc).toMatchObject({ projection_md: '', ydoc: null, space_id: fx.spaceId, folder_id: null, list_id: null });
    const entries = await docActivity();
    expect(entries.map((entry) => [entry.operation, entry.revision, entry.actor_id])).toEqual([
      ['create_doc', 1, fx.actorId],
      ['create_doc', 1, fx.actorId],
    ]);
    expect(entries[0]).toMatchObject({ item_id: first.id, before: null, after: { id: first.id, ref: 'DOC-1', title: 'First doc', location: { kind: 'space', id: fx.spaceId } } });
  });

  it('[core:doc-create-and-read] reading by id and by ref (in any case) returns the same doc, with the summary, projection, who created it and who changed it', async () => {
    const created = await newDoc('Reading Notes');

    const byId = await core.getDoc(fx.ctx, created.id);
    const byRef = await core.getDoc(fx.ctx, 'doc-1');

    expect(byRef).toEqual(byId);
    expect(byId).toMatchObject({
      id: created.id,
      ref: 'DOC-1',
      title: 'Reading Notes',
      location: { kind: 'space', id: fx.spaceId },
      excerpt: '',
      wordCount: 0,
      revision: 1,
      contentMd: '',
      createdByActorId: fx.actorId,
      updatedByActorId: fx.actorId,
    });
    expect(byId.createdAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(byId.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
  });

  it('[core:doc-create-and-read] a task id, a task ref, text that is neither an id nor a ref and a doc that does not exist are not a doc', async () => {
    const task = await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'A task' });
    await newDoc('A doc');

    expect(await domainErrorOf(core.getDoc(fx.ctx, task.id))).toEqual(NOT_FOUND_DOC);
    expect(await domainErrorOf(core.getDoc(fx.ctx, task.ref))).toMatchObject({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    expect(await domainErrorOf(core.getDoc(fx.ctx, 'DOC-99'))).toEqual(NOT_FOUND_DOC);
    expect(await domainErrorOf(core.getDoc(fx.ctx, randomUUID()))).toEqual(NOT_FOUND_DOC);
    expect(await domainErrorOf(core.getDoc(fx.ctx, 'nothing'))).toMatchObject({ kind: 'validation', issues: [{ path: ['doc'], code: 'invalid_locator' }] });
    expect(await domainErrorOf(core.renameDoc(fx.ctx, task.id, { title: 'x' }, key()))).toEqual(NOT_FOUND_DOC);
  });

  it('[core:doc-create-and-read] an archived or deleted doc is neither read nor renamed', async () => {
    const archived = await newDoc('Archived');
    const deleted = await newDoc('Deleted');
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deleted.id]);

    for (const doc of [archived, deleted]) {
      expect(await domainErrorOf(core.getDoc(fx.ctx, doc.id))).toEqual(NOT_FOUND_DOC);
      expect(await domainErrorOf(core.getDoc(fx.ctx, doc.ref))).toEqual(NOT_FOUND_DOC);
      expect(await domainErrorOf(core.renameDoc(fx.ctx, doc.id, { title: 'Another' }, key()))).toEqual(NOT_FOUND_DOC);
    }
  });

  it('[core:doc-create-and-read] an actor from outside the workspace is forbidden even for reading', async () => {
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    await newDoc('A doc');

    expect(await domainErrorOf(core.getDoc({ workspaceId: fx.workspaceId, actorId: stranger.actorId }, 'DOC-1'))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.listDocs({ workspaceId: fx.workspaceId, actorId: stranger.actorId }, {}))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:doc-initial-content] create with the initial content', () => {
  it('[core:doc-initial-content] the content becomes the projection in the same transaction; the summary and the word count come out of it, and the list does not return it', async () => {
    const markdown = '# Title\n\nA **text** with [link](https://x.test) and `code`.\n\n```ts\nconst outside = 1;\n```\n';
    const created = await newDoc('With content', { contentMd: markdown });

    expect((await rowsOf(created.id)).doc).toMatchObject({ projection_md: markdown, ydoc: null });
    const opened = await core.getDoc(fx.ctx, created.ref);
    expect(opened.contentMd).toBe(markdown);
    expect(opened.excerpt).toBe('Title A text with link and code.');
    expect(opened.wordCount).toBe(7);
    const [listed] = (await core.listDocs(fx.ctx, {})).items;
    expect(listed).toMatchObject({ id: created.id, excerpt: 'Title A text with link and code.', wordCount: 7 });
    expect(listed).not.toHaveProperty('contentMd');
    expect((await docActivity())[0]?.after).not.toHaveProperty('contentMd');
    expect(JSON.stringify(await docActivity())).not.toContain('code');
  });

  it('[core:doc-initial-content] the content is stored in NFC, and the summary goes past 180 characters with an ellipsis', async () => {
    const created = await newDoc('Long', { contentMd: `Café ${'words '.repeat(60)}` });

    const opened = await core.getDoc(fx.ctx, created.id);
    expect(opened.contentMd.startsWith('Café words')).toBe(true);
    expect(opened.excerpt).toHaveLength(181);
    expect(opened.excerpt.endsWith('…')).toBe(true);
    expect(opened.wordCount).toBe(61);
  });
});

describe('[core:doc-limit] the content size', () => {
  it('[core:doc-limit] exactly 1 MiB in bytes passes, including with multi-byte characters', async () => {
    const exact = await newDoc('At the limit', { contentMd: 'a'.repeat(DOC_MAX_BYTES) });
    const multibyte = await newDoc('At the limit with accent', { contentMd: 'é'.repeat(DOC_MAX_BYTES / 2) });

    expect((await core.getDoc(fx.ctx, exact.id)).contentMd).toHaveLength(DOC_MAX_BYTES);
    expect((await core.getDoc(fx.ctx, multibyte.id)).contentMd).toHaveLength(DOC_MAX_BYTES / 2);
    expect((await core.listDocs(fx.ctx, {})).items).toHaveLength(2);
  });

  it('[core:doc-limit] 1 byte more is too_big at contentMd and writes nothing: neither item, nor ref, nor key', async () => {
    await newDoc('Existing');
    const before = await docCounts();
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const location = { kind: 'space', id: fx.spaceId } as const;

    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Large', location, contentMd: 'a'.repeat(DOC_MAX_BYTES + 1) }, 'large-1'))).toEqual({
      kind: 'validation',
      issues: [{ path: ['contentMd'], code: 'too_big' }],
    });
    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Large', location, contentMd: 'é'.repeat(DOC_MAX_BYTES / 2 + 1) }, 'large-2'))).toMatchObject({
      kind: 'validation',
    });

    expect(await docCounts()).toEqual(before);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect((await newDoc('Next')).ref).toBe('DOC-2');
  });

  it('[core:doc-limit] the NUL character is refused and writes nothing', async () => {
    const before = await docCounts();

    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Com NUL', location: { kind: 'space', id: fx.spaceId }, contentMd: 'a\u0000b' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['contentMd'], code: 'invalid_character' }],
    });
    expect(await docCounts()).toEqual(before);
  });
});

describe('[core:doc-location] the doc location', () => {
  it('[core:doc-location] creates in a space, a folder and a list, and each location shows up in the doc read', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inSpace = await newDoc('In the space');
    const inFolder = await newDoc('In the folder', { location: { kind: 'folder', id: folder.id } });
    const inList = await newDoc('In the list', { location: { kind: 'list', id: fx.listId } });

    expect((await core.getDoc(fx.ctx, inSpace.id)).location).toEqual({ kind: 'space', id: fx.spaceId });
    expect((await core.getDoc(fx.ctx, inFolder.id)).location).toEqual({ kind: 'folder', id: folder.id });
    expect((await core.getDoc(fx.ctx, inList.id)).location).toEqual({ kind: 'list', id: fx.listId });
    expect((await rowsOf(inFolder.id)).doc).toMatchObject({ space_id: null, folder_id: folder.id, list_id: null });
    expect((await rowsOf(inList.id)).doc).toMatchObject({ space_id: null, folder_id: null, list_id: fx.listId });
  });

  it('[core:doc-location] a location that does not exist, or is from another workspace, gives not_found of the right resource and writes nothing', async () => {
    const other = await createCoreFixture(testDb.db, 'Foreign workspace');
    const otherFolder = await createFolder(testDb.db, { workspaceId: other.workspaceId, spaceId: other.spaceId });
    const before = await docCounts();
    const attempt = (location: Parameters<ApiCore['createDoc']>[1]['location']) => core.createDoc(fx.ctx, { title: 'No location', location }, key());

    expect(await domainErrorOf(attempt({ kind: 'space', id: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(attempt({ kind: 'folder', id: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(attempt({ kind: 'list', id: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(attempt({ kind: 'space', id: other.spaceId }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(attempt({ kind: 'folder', id: otherFolder.id }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(attempt({ kind: 'list', id: other.listId }))).toEqual({ kind: 'not_found', resource: 'list' });

    expect(await docCounts()).toEqual(before);
  });
});

describe('[core:doc-idempotent] the idempotency key', () => {
  it('[core:doc-idempotent] the same key with the same request returns the stored response, without creating another doc or another activity, even after the doc changes', async () => {
    const input = { title: 'Only once', location: { kind: 'space', id: fx.spaceId }, contentMd: 'text' } as const;

    const first = await core.createDoc(fx.ctx, input, 'same-key');
    await core.renameDoc(fx.ctx, first.response.id, { title: 'Renamed after' }, key());
    const second = await core.createDoc(fx.ctx, input, 'same-key');

    expect(first.replayed).toBe(false);
    expect(second).toEqual({ response: first.response, replayed: true });
    expect(second.response.revision).toBe(1);
    expect((await docCounts())).toMatchObject({ items: '1', docs: '1' });
    expect((await docActivity()).map((entry) => entry.operation)).toEqual(['create_doc', 'rename_doc']);
  });

  it('[core:doc-idempotent] the same key with another request is conflict idempotency, in creation and in renaming', async () => {
    const location = { kind: 'space', id: fx.spaceId } as const;
    const created = await core.createDoc(fx.ctx, { title: 'Original', location }, 'key-a');
    await core.renameDoc(fx.ctx, created.response.id, { title: 'New name' }, 'key-b');

    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Another title', location }, 'key-a'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Original', location, contentMd: 'x' }, 'key-a'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.renameDoc(fx.ctx, created.response.id, { title: 'Third name' }, 'key-b'))).toEqual({ kind: 'conflict', reason: 'idempotency' });

    expect((await docCounts())).toMatchObject({ items: '1' });
    expect((await core.getDoc(fx.ctx, created.response.id)).title).toBe('New name');
  });

  it('[core:doc-idempotent] repeating the rename returns the stored response and does not raise the revision again', async () => {
    const created = await newDoc('Before');

    const first = await core.renameDoc(fx.ctx, created.ref, { title: 'After' }, 'rename-1');
    const second = await core.renameDoc(fx.ctx, created.ref, { title: 'After' }, 'rename-1');

    expect(first).toEqual({ response: { id: created.id, ref: 'DOC-1', title: 'After', revision: 2 }, replayed: false });
    expect(second).toEqual({ response: first.response, replayed: true });
    expect((await core.getDoc(fx.ctx, created.id)).revision).toBe(2);
    expect((await docActivity()).filter((entry) => entry.operation === 'rename_doc')).toHaveLength(1);
  });

  it('[core:doc-idempotent] the same key at the same time creates a single doc, and all the calls get the same response', async () => {
    const input = { title: 'Concurrent', location: { kind: 'space', id: fx.spaceId } } as const;

    const results = await Promise.all(Array.from({ length: 6 }, () => core.createDoc(fx.ctx, input, 'race')));

    expect(new Set(results.map((result) => result.response.id)).size).toBe(1);
    expect(results.filter((result) => !result.replayed)).toHaveLength(1);
    expect(await docCounts()).toMatchObject({ items: '1', docs: '1', keys: '1', next: '2' });
    expect(await docActivity()).toHaveLength(1);
  });
});

describe('[core:doc-agent-forbidden] only the person writes docs', () => {
  it('[core:doc-agent-forbidden] the agent is forbidden in creating and renaming, before reserving the key, without debiting the quota nor writing; reading holds', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const doc = await newDoc('From the person', { contentMd: 'text' });
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const before = await docCounts();
    const forbidden = { kind: 'forbidden' };

    expect(await domainErrorOf(core.createDoc(grant.ctx, { title: 'Of the agent', location: { kind: 'space', id: fx.spaceId } }, 'agent-1'))).toEqual(forbidden);
    expect(await domainErrorOf(core.renameDoc(grant.ctx, doc.id, { title: 'Of the agent' }, 'agent-2'))).toEqual(forbidden);

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect(await docCounts()).toEqual(before);
    expect((await core.getDoc(grant.ctx, doc.ref)).title).toBe('From the person');
    expect((await core.listDocs(grant.ctx, {})).items).toHaveLength(1);
  });
});

describe('[core:doc-rename] rename the doc', () => {
  it('[core:doc-rename] raises the revision and updated_at, writes the activity with the before and after and the new revision, by id and by ref', async () => {
    const created = await newDoc('old Title');
    const before = await core.getDoc(fx.ctx, created.id);
    await testDb.pool.query(`UPDATE items SET updated_at = updated_at - interval '1 hour' WHERE id = $1`, [created.id]);
    const stale = await core.getDoc(fx.ctx, created.id);

    const byId = await core.renameDoc(fx.ctx, created.id, { title: '  New title  ' }, key());
    const byRef = await core.renameDoc(fx.ctx, 'doc-1', { title: 'Final title' }, key());

    expect(byId.response).toEqual({ id: created.id, ref: 'DOC-1', title: 'New title', revision: 2 });
    expect(byRef.response).toEqual({ id: created.id, ref: 'DOC-1', title: 'Final title', revision: 3 });
    const after = await core.getDoc(fx.ctx, created.id);
    expect(after).toMatchObject({ title: 'Final title', revision: 3, contentMd: before.contentMd });
    expect(Date.parse(after.updatedAt)).toBeGreaterThan(Date.parse(stale.updatedAt));
    const renames = (await docActivity()).filter((entry) => entry.operation === 'rename_doc');
    expect(renames.map(({ item_id, before: was, after: now, revision }) => ({ item_id, was, now, revision }))).toEqual([
      { item_id: created.id, was: { title: 'old Title' }, now: { title: 'New title' }, revision: 2 },
      { item_id: created.id, was: { title: 'New title' }, now: { title: 'Final title' }, revision: 3 },
    ]);
  });

  it('[core:doc-rename] a title equal to the current one only stores the response: no activity, no new revision, no change to updated_at', async () => {
    const created = await newDoc('Same');
    const before = await core.getDoc(fx.ctx, created.id);
    const activityBefore = await docActivity();

    const same = await core.renameDoc(fx.ctx, created.ref, { title: ' Same ' }, 'same-1');

    expect(same).toEqual({ response: { id: created.id, ref: 'DOC-1', title: 'Same', revision: 1 }, replayed: false });
    expect(await core.getDoc(fx.ctx, created.id)).toEqual(before);
    expect(await docActivity()).toEqual(activityBefore);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).map((entry) => entry.key)).toContain('same-1');
  });

  it('[core:doc-rename] updatedByActorId is who renamed, and createdByActorId remains who created', async () => {
    const { actor: second } = await createUserActor(testDb.db, { workspaceId: fx.workspaceId, name: 'Another person' });
    const created = await newDoc('From the first person');

    await core.renameDoc({ workspaceId: fx.workspaceId, actorId: second.id }, created.ref, { title: 'From the second person' }, key());

    const opened = await core.getDoc(fx.ctx, created.id);
    expect(opened).toMatchObject({ createdByActorId: fx.actorId, updatedByActorId: second.id, revision: 2 });
    expect((await core.listDocs(fx.ctx, {})).items[0]?.updatedByActorId).toBe(second.id);
  });

  it('[core:doc-rename] the title follows the creation rules (trimmed, NFC, no NUL, 1 to 500) and the refusal writes nothing', async () => {
    const created = await newDoc('Rules');
    const before = await docCounts();

    expect(await domainErrorOf(core.renameDoc(fx.ctx, created.id, { title: '   ' }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.renameDoc(fx.ctx, created.id, { title: 'a\u0000b' }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['title'], code: 'invalid_character' }],
    });
    expect(await domainErrorOf(core.renameDoc(fx.ctx, created.id, { title: 'x'.repeat(501) }, key()))).toMatchObject({ kind: 'validation' });
    expect((await core.renameDoc(fx.ctx, created.id, { title: 'Café' }, key())).response.title).toBe('Café');

    expect((await docCounts())).toMatchObject({ items: before?.items, docs: before?.docs });
  });
});

describe('[core:doc-list] the list of docs', () => {
  async function setUpdatedAt(id: string, instant: string) {
    await testDb.pool.query('UPDATE items SET updated_at = $2::timestamptz WHERE id = $1', [id, instant]);
  }

  it('[core:doc-list] goes from the most recent to the oldest by updated_at and, on a tie, by the higher id', async () => {
    const [oldest, middle, newest] = [await newDoc('Old'), await newDoc('Middle'), await newDoc('New')];
    await setUpdatedAt(oldest.id, '2026-11-01T10:00:00Z');
    await setUpdatedAt(middle.id, '2026-11-02T10:00:00Z');
    await setUpdatedAt(newest.id, '2026-11-03T10:00:00Z');

    expect((await core.listDocs(fx.ctx, {})).items.map((doc) => doc.title)).toEqual(['New', 'Middle', 'Old']);

    await core.renameDoc(fx.ctx, oldest.id, { title: 'Old renamed' }, key());
    expect((await core.listDocs(fx.ctx, {})).items.map((doc) => doc.title)).toEqual(['Old renamed', 'New', 'Middle']);
  });

  it('[core:doc-list] paging with equal updated_at neither repeats nor skips, and the cursor keeps the microseconds (one doc 1 µs after the other)', async () => {
    const created = [];
    for (let index = 0; index < 5; index += 1) created.push(await newDoc(`Same ${String(index)}`));
    for (const doc of created) await setUpdatedAt(doc.id, '2026-11-05T10:00:00.123456Z');
    const expected = [...created.map((doc) => doc.id)].sort().reverse();

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<ApiCore['listDocs']>> = await core.listDocs(fx.ctx, { limit: 2, ...(cursor === null ? {} : { cursor }) });
      seen.push(...page.items.map((doc) => doc.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(seen).toEqual(expected);
    expect(pages).toBe(3);

    const [first, second] = created;
    if (first === undefined || second === undefined) throw new Error('test docs');
    await setUpdatedAt(first.id, '2026-11-06T10:00:00.123457Z');
    await setUpdatedAt(second.id, '2026-11-06T10:00:00.123456Z');
    const head = await core.listDocs(fx.ctx, { limit: 1 });
    expect(head.items.map((doc) => doc.id)).toEqual([first.id]);
    const next = await core.listDocs(fx.ctx, { limit: 1, cursor: head.nextCursor });
    expect(next.items.map((doc) => doc.id)).toEqual([second.id]);
  });

  it('[core:doc-list] the filter holds for one location (space, folder or list, without descending into the children); a nonexistent location is not_found, and the cursor holds only for the same filter', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId });
    const inSpace = await newDoc('In the space');
    const inFolder = await newDoc('In the folder', { location: { kind: 'folder', id: folder.id } });
    const inList = await newDoc('In the list', { location: { kind: 'list', id: fx.listId } });
    const titles = async (filter: Parameters<ApiCore['listDocs']>[1]) => (await core.listDocs(fx.ctx, filter)).items.map((doc) => doc.id);

    expect(await titles({ spaceId: fx.spaceId })).toEqual([inSpace.id]);
    expect(await titles({ folderId: folder.id })).toEqual([inFolder.id]);
    expect(await titles({ listId: fx.listId })).toEqual([inList.id]);
    expect((await titles({})).sort()).toEqual([inSpace.id, inFolder.id, inList.id].sort());
    expect(await domainErrorOf(core.listDocs(fx.ctx, { spaceId: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'space' });
    expect(await domainErrorOf(core.listDocs(fx.ctx, { folderId: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'folder' });
    expect(await domainErrorOf(core.listDocs(fx.ctx, { listId: randomUUID() }))).toEqual({ kind: 'not_found', resource: 'list' });
    expect(await domainErrorOf(core.listDocs(fx.ctx, { spaceId: fx.spaceId, listId: fx.listId }))).toMatchObject({ kind: 'validation' });

    await newDoc('Another in the space');
    const head = await core.listDocs(fx.ctx, { spaceId: fx.spaceId, limit: 1 });
    expect(head.nextCursor).not.toBeNull();
    expect(await domainErrorOf(core.listDocs(fx.ctx, { listId: fx.listId, cursor: head.nextCursor }))).toEqual({
      kind: 'validation',
      issues: [{ path: ['cursor'], code: 'cursor_query_mismatch' }],
    });
  });

  it('[core:doc-list] leaves out archived and deleted docs, and the task never appears as a doc', async () => {
    const visible = await newDoc('Visible');
    const archived = await newDoc('Archived');
    const deleted = await newDoc('Deleted');
    await createTaskViaCore(testDb.db, { ...fx.ctx, listId: fx.listId, title: 'Task' });
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deleted.id]);

    expect((await core.listDocs(fx.ctx, {})).items.map((doc) => doc.id)).toEqual([visible.id]);
    expect((await core.listDocs(fx.ctx, { spaceId: fx.spaceId })).items.map((doc) => doc.id)).toEqual([visible.id]);
  });

  it('[core:doc-list] the doc written directly in the database (with no activity) has null updatedByActorId, and the summary brings the excerpt and the words', async () => {
    const { item } = await insertDocRow(testDb.db, {
      workspaceId: fx.workspaceId,
      authorActorId: fx.actorId,
      title: 'Direct in the database',
      ref: 'DOC-50',
      spaceId: fx.spaceId,
      projectionMd: '## Two terms',
    });

    const listed = (await core.listDocs(fx.ctx, {})).items[0];

    expect(listed).toMatchObject({ id: item.id, ref: 'DOC-50', updatedByActorId: null, excerpt: 'Two terms', wordCount: 2, revision: 1 });
  });
});

describe('[core:doc-hierarchy] the docs in the hierarchy', () => {
  it('[core:doc-hierarchy] they appear in space, folder and list, by creation and id, without archived or deleted ones, nor those of another workspace', async () => {
    const folder = await createFolder(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, name: 'Folder' });
    const { list: folderList } = await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId, folderId: folder.id, name: 'Folder list' });
    const inSpace = await newDoc('Space doc');
    const secondInSpace = await newDoc('Another doc of the space');
    const inFolder = await newDoc('Folder doc', { location: { kind: 'folder', id: folder.id } });
    const inList = await newDoc('List doc', { location: { kind: 'list', id: fx.listId } });
    const inFolderList = await newDoc('List doc of the folder', { location: { kind: 'list', id: folderList.id } });
    const archived = await newDoc('Archived');
    const deleted = await newDoc('Deleted', { location: { kind: 'folder', id: folder.id } });
    await testDb.pool.query('UPDATE items SET archived_at = now() WHERE id = $1', [archived.id]);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deleted.id]);
    const other = await createCoreFixture(testDb.db, 'Foreign workspace');
    const foreign = await newDoc('From the other workspace', { ctx: other.ctx, location: { kind: 'space', id: other.spaceId } });

    const { spaces } = await core.getHierarchy(fx.ctx);

    const space = spaces.find((candidate) => candidate.id === fx.spaceId);
    expect(space?.docs).toEqual([
      { id: inSpace.id, ref: 'DOC-1', title: 'Space doc' },
      { id: secondInSpace.id, ref: 'DOC-2', title: 'Another doc of the space' },
    ]);
    expect(space?.folders[0]?.docs).toEqual([{ id: inFolder.id, ref: 'DOC-3', title: 'Folder doc' }]);
    expect(space?.lists.find((candidate) => candidate.id === fx.listId)?.docs).toEqual([{ id: inList.id, ref: 'DOC-4', title: 'List doc' }]);
    expect(space?.folders[0]?.lists[0]?.docs).toEqual([{ id: inFolderList.id, ref: 'DOC-5', title: 'List doc of the folder' }]);
    expect(JSON.stringify(spaces)).not.toContain('From the other workspace');
    expect((await core.getHierarchy(other.ctx)).spaces[0]?.docs).toEqual([{ id: foreign.id, ref: 'DOC-1', title: 'From the other workspace' }]);
  });

  it('[core:doc-hierarchy] without docs, each level brings an empty list', async () => {
    const { spaces } = await core.getHierarchy(fx.ctx);

    expect(spaces[0]?.docs).toEqual([]);
    expect(spaces[0]?.lists[0]?.docs).toEqual([]);
  });
});

describe('[core:doc-isolation] one workspace does not see the doc of the other', () => {
  it('[core:doc-isolation] reading, listing with a location, renaming and creating with the id or location of someone else give not_found, the same as an id that does not exist, without leaking the title or the text', async () => {
    const other = await createCoreFixture(testDb.db, 'Foreign workspace');
    const otherFolder = await createFolder(testDb.db, { workspaceId: other.workspaceId, spaceId: other.spaceId });
    await newDoc('Doc of Aurora');
    await newDoc('First of the other one', { ctx: other.ctx, location: { kind: 'space', id: other.spaceId } });
    const secret = await newDoc('Sensitive foreign Title', { ctx: other.ctx, location: { kind: 'space', id: other.spaceId }, contentMd: 'Sensitive foreign Text' });
    const before = await docCounts();
    const otherBefore = await docCounts(other.workspaceId);
    const missing = randomUUID();

    const foreignRead = await domainErrorOf(core.getDoc(fx.ctx, secret.id));
    const foreignRef = await domainErrorOf(core.getDoc(fx.ctx, secret.ref));
    const foreignRename = await domainErrorOf(core.renameDoc(fx.ctx, secret.id, { title: 'Invaded' }, key()));
    const foreignRenameByRef = await domainErrorOf(core.renameDoc(fx.ctx, secret.ref, { title: 'Invaded' }, key()));
    const missingRead = await domainErrorOf(core.getDoc(fx.ctx, missing));
    const missingRename = await domainErrorOf(core.renameDoc(fx.ctx, missing, { title: 'Invaded' }, key()));

    expect([foreignRead, foreignRef, foreignRename, foreignRenameByRef, missingRead, missingRename]).toEqual(Array.from({ length: 6 }, () => NOT_FOUND_DOC));
    const listAttempts = [
      { foreign: { spaceId: other.spaceId }, missing: { spaceId: missing } },
      { foreign: { folderId: otherFolder.id }, missing: { folderId: missing } },
      { foreign: { listId: other.listId }, missing: { listId: missing } },
    ] as const;
    for (const attempt of listAttempts) {
      expect(await domainErrorOf(core.listDocs(fx.ctx, attempt.foreign))).toEqual(await domainErrorOf(core.listDocs(fx.ctx, attempt.missing)));
    }
    const locations = [
      [{ kind: 'space', id: other.spaceId }, { kind: 'space', id: missing }],
      [{ kind: 'folder', id: otherFolder.id }, { kind: 'folder', id: missing }],
      [{ kind: 'list', id: other.listId }, { kind: 'list', id: missing }],
    ] as const;
    for (const [foreign, absent] of locations) {
      const refused = await domainErrorOf(core.createDoc(fx.ctx, { title: 'Intruder', location: foreign }, key()));
      expect(refused).toEqual(await domainErrorOf(core.createDoc(fx.ctx, { title: 'Intruder', location: absent }, key())));
      expect(JSON.stringify(refused)).not.toContain('confidential');
    }

    expect(await docCounts()).toEqual(before);
    expect(await docCounts(other.workspaceId)).toEqual(otherBefore);
    expect((await core.getDoc(other.ctx, secret.id)).title).toBe('Sensitive foreign Title');
    expect(JSON.stringify([...(await core.listDocs(fx.ctx, {})).items])).not.toContain('confidential');
  });
});

describe('[core:doc-concurrent-refs] concurrency', () => {
  it('[core:doc-concurrent-refs] simultaneous creations give distinct refs with no gaps, one activity per doc', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, index) => newDoc(`Simultaneous ${String(index)}`)));

    expect(results.map((doc) => doc.ref).sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)))).toEqual(Array.from({ length: 12 }, (_, index) => `DOC-${String(index + 1)}`));
    expect(new Set(results.map((doc) => doc.id)).size).toBe(12);
    expect(await docCounts()).toMatchObject({ items: '12', docs: '12', next: '13' });
    expect(await docActivity()).toHaveLength(12);
  });

  it('[core:doc-concurrent-refs] creations in two workspaces at the same time each number from 1', async () => {
    const other = await createCoreFixture(testDb.db, 'Parallel workspace');

    await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        index % 2 === 0 ? newDoc(`A${String(index)}`) : newDoc(`B${String(index)}`, { ctx: other.ctx, location: { kind: 'space', id: other.spaceId } }),
      ),
    );

    for (const target of [fx, other]) {
      const result = await testDb.pool.query<{ ref: string }>(`SELECT ref FROM items WHERE workspace_id = $1 AND type = 'doc'`, [target.workspaceId]);
      expect(result.rows.map((row) => row.ref).sort()).toEqual(Array.from({ length: 5 }, (_, index) => `DOC-${String(index + 1)}`).sort());
    }
  });

  it('[core:doc-concurrent-refs] simultaneous renames end consistent, without a database error: the revision rises once per new title and the last write wins', async () => {
    const created = await newDoc('Original');

    const results = await Promise.all(Array.from({ length: 6 }, (_, index) => core.renameDoc(fx.ctx, created.id, { title: `Title ${String(index)}` }, key())));

    expect(results.map((result) => result.response.revision).sort()).toEqual([2, 3, 4, 5, 6, 7]);
    const opened = await core.getDoc(fx.ctx, created.id);
    expect(opened.revision).toBe(7);
    expect(opened.title).toMatch(/^Title \d$/);
    const renames = (await docActivity()).filter((entry) => entry.operation === 'rename_doc');
    expect(renames.map((entry) => entry.revision).sort()).toEqual([2, 3, 4, 5, 6, 7]);
    expect(await testDb.db.select({ title: items.title }).from(items).where(eq(items.id, created.id))).toEqual([{ title: opened.title }]);
    expect((await testDb.db.select({ id: docs.itemId }).from(docs).where(eq(docs.itemId, created.id)))).toHaveLength(1);
  });

  it('[core:doc-concurrent-refs] renaming and creating at the same time do not get in the way of one another', async () => {
    const created = await newDoc('Base');

    const [renamed, another] = await Promise.all([
      core.renameDoc(fx.ctx, created.id, { title: 'Base renamed' }, key()),
      newDoc('Other', { location: { kind: 'space', id: fx.spaceId } }),
    ]);

    expect(renamed.response.revision).toBe(2);
    expect(another.ref).toBe('DOC-2');
  });
});
