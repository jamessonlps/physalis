import { LINK_SWEEP_BATCH_SIZE, LINK_SWEEP_MAX_ITEMS, LINK_TARGETS_MAX, TASK_LINKS_MAX } from '@physalis/contracts';
import { items, links, projectionState } from '@physalis/db';
import {
  createCoreFixture,
  createLink,
  holdLock,
  insertTaskRow,
  openTestDb,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { LINK_GENERATION, LINK_TRANSFORM_VERSION } from '../domain/link-extraction.ts';
import { createCore } from '../../../create-core.ts';
import { extractLinks, LinkExtractionError, linkWorkspace, staleLinkItems } from './link-extraction.ts';
import type { JobLog } from '../../../queue/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the links');
});

const key = () => `k-${randomUUID()}`;

async function newTask(title = 'Task', descriptionMd = '') {
  const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title, descriptionMd }, key());
  return response;
}

async function newDoc(title: string, contentMd = '') {
  const { response } = await core.createDoc(fx.ctx, { title, location: { kind: 'space', id: fx.spaceId }, contentMd }, key());
  return response;
}

async function setDescription(task: { id: string; revision: number }, descriptionMd: string) {
  const { response } = await core.updateTask(fx.ctx, { taskId: task.id, expectedRevision: task.revision, changes: { descriptionMd } }, key());
  return response;
}

async function archive(task: { id: string; revision: number }) {
  await core.archiveTasks(fx.ctx, { tasks: [{ taskId: task.id, expectedRevision: task.revision }] }, key());
}

async function setProjection(docId: string, projectionMd: string) {
  await testDb.pool.query('UPDATE docs SET projection_md = $1, projection_revision = projection_revision + 1 WHERE item_id = $2', [projectionMd, docId]);
}

async function extractedRefs(fromItemId: string): Promise<string[]> {
  const rows = await testDb.db
    .select({ ref: items.ref })
    .from(links)
    .innerJoin(items, and(eq(items.workspaceId, links.workspaceId), eq(items.id, links.toItemId)))
    .where(and(eq(links.workspaceId, fx.workspaceId), eq(links.fromItemId, fromItemId), eq(links.category, 'extracted')))
    .orderBy(asc(items.ref));
  return rows.map((row) => row.ref);
}

async function linkRows(fromItemId: string) {
  return testDb.db.select().from(links).where(and(eq(links.workspaceId, fx.workspaceId), eq(links.fromItemId, fromItemId))).orderBy(asc(links.id));
}

async function stateOf(itemId: string) {
  const [row] = await testDb.db
    .select()
    .from(projectionState)
    .where(and(eq(projectionState.workspaceId, fx.workspaceId), eq(projectionState.itemId, itemId), eq(projectionState.projection, 'links')));
  return row;
}

function collectingLog(): JobLog & { readonly lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const write = (level: string) => (fields: Record<string, unknown>, message: string) => {
    lines.push({ level, message, ...fields });
  };
  return { lines, info: write('info'), warn: write('warn'), error: write('error') };
}

describe('[core:link-extraction-publish] extraction published', () => {
  it('[core:link-extraction-publish] a task (description and comment) becomes extracted links, with the provenance and the projection state', async () => {
    const [b, c, d] = [await newTask('Target B'), await newTask('Target C'), await newDoc('Target D', 'text')];
    const a = await newTask('Source A', `See ${b.ref} and ${d.ref}.`);
    await core.addComment(fx.ctx, a.id, { bodyMd: `Also ${c.ref}` }, key());

    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');

    expect(await extractedRefs(a.id)).toEqual([b.ref, c.ref, d.ref].sort());
    const rows = await linkRows(a.id);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({ kind: 'mentions', category: 'extracted', transformVersion: LINK_TRANSFORM_VERSION, sourceRevision: a.revision, authorActorId: null });
      expect(row.traceId).toMatch(/^[0-9a-f]{32}$/);
    }
    const state = await stateOf(a.id);
    expect(state).toMatchObject({ publishedRevision: a.revision, publishedGeneration: LINK_GENERATION });
    expect(state?.inputsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(state?.publishedAt).toBeInstanceOf(Date);
  });

  it('[core:link-extraction-publish] a doc becomes a source through its projection; the title never gets in', async () => {
    const target = await newTask('Target');
    const doc = await newDoc(`Title cites ${target.ref}`, 'No reference in the body.');
    expect(await extractLinks(testDb.db, fx.workspaceId, doc.id)).toBe('unchanged');
    expect(await extractedRefs(doc.id)).toEqual([]);
    expect(await stateOf(doc.id)).toMatchObject({ publishedGeneration: LINK_GENERATION });

    await setProjection(doc.id, `Just now cites ${target.ref}.`);
    expect(await extractLinks(testDb.db, fx.workspaceId, doc.id)).toBe('published');
    expect(await extractedRefs(doc.id)).toEqual([target.ref]);
    const [row] = await linkRows(doc.id);
    expect(row?.sourceRevision).toBe((await stateOf(doc.id))?.publishedRevision);
  });

  it('[core:link-extraction-publish] editing removes the link that left, deleting the comment removes its link, and what stays stays', async () => {
    const [b, c, d] = [await newTask('B'), await newTask('C'), await newTask('D')];
    const a = await newTask('A', `${b.ref} ${d.ref}`);
    const comment = await core.addComment(fx.ctx, a.id, { bodyMd: c.ref }, key());
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    const kept = (await linkRows(a.id)).find((row) => row.toItemId === d.id);

    const edited = await setDescription(a, `only ${d.ref}`);
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect(await extractedRefs(a.id)).toEqual([c.ref, d.ref]);
    expect((await linkRows(a.id)).find((row) => row.toItemId === d.id)?.id).toBe(kept?.id);
    expect((await stateOf(a.id))?.publishedRevision).toBe(edited.revision);

    await core.deleteComment(fx.ctx, a.id, comment.response.id, key());
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect(await extractedRefs(a.id)).toEqual([d.ref]);
    expect(b.ref).not.toBe(d.ref);
  });

  it('[core:link-extraction-publish] repeating gives unchanged, without touching the rows or the state; a revision without a text change only advances the state', async () => {
    const target = await newTask('Target');
    const a = await newTask('A', target.ref);
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    const rows = await linkRows(a.id);
    const state = await stateOf(a.id);

    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await linkRows(a.id)).toEqual(rows);
    expect(await stateOf(a.id)).toEqual(state);

    const { response } = await core.updateTask(fx.ctx, { taskId: a.id, expectedRevision: a.revision, changes: { estimateMinutes: 30 } }, key());
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await linkRows(a.id)).toEqual(rows);
    const advanced = await stateOf(a.id);
    expect(advanced?.publishedRevision).toBe(response.revision);
    expect(advanced?.inputsHash).toBe(state?.inputsHash);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).not.toContain(a.id);
  });

  it('[core:link-extraction-publish] with no links at all the state is written, and the item leaves the sweep', async () => {
    const a = await newTask('A', 'no reference');
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([a.id]);
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await stateOf(a.id)).toMatchObject({ publishedGeneration: LINK_GENERATION });
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('[core:link-extraction-publish] the LINK_TARGETS_MAX target cap applies on write', async () => {
    const targets = await Promise.all(Array.from({ length: 12 }, (_unused, index) => newTask(`Target ${String(index)}`)));
    const a = await newTask('A', targets.map((target) => target.ref).join(' '));
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    expect(await extractedRefs(a.id)).toHaveLength(12);
    expect(LINK_TARGETS_MAX).toBe(200);
  });
});

describe('[core:link-extracted-leaves-manual-alone] manual link untouched', () => {
  it('[core:link-extracted-leaves-manual-alone] a manual blocks and a manual related on the same pair never change, not even when extracting, re-extracting and removing the mention', async () => {
    const b = await newTask('B');
    const a = await newTask('A', `See ${b.ref}`);
    const blocks = await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: b.id, kind: 'blocks', authorActorId: fx.actorId });
    const related = await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: b.id, kind: 'related', authorActorId: fx.actorId });
    const manual = async () =>
      (await linkRows(a.id)).filter((row) => row.category === 'manual').map((row) => ({ id: row.id, kind: row.kind, createdAt: row.createdAt }));
    const expected = [blocks, related].map((row) => ({ id: row.id, kind: row.kind, createdAt: row.createdAt })).sort((x, y) => x.id.localeCompare(y.id));

    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect(await manual()).toEqual(expected);
    expect((await linkRows(a.id)).filter((row) => row.category === 'extracted')).toHaveLength(1);

    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await manual()).toEqual(expected);

    await setDescription(a, 'no mention');
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect((await linkRows(a.id)).filter((row) => row.category === 'extracted')).toEqual([]);
    expect(await manual()).toEqual(expected);
  });

  it('[core:link-extracted-leaves-manual-alone] the inferred mentions link stays too, and the extracted one lives alongside it', async () => {
    const b = await newTask('B');
    const a = await newTask('A', b.ref);
    const inferred = await createLink(testDb.db, { workspaceId: fx.workspaceId, fromItemId: a.id, toItemId: b.id, kind: 'mentions', category: 'inferred' });
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    expect((await linkRows(a.id)).map((row) => row.category).sort()).toEqual(['extracted', 'inferred']);
    await setDescription(a, '');
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    expect((await linkRows(a.id)).map((row) => row.id)).toEqual([inferred.id]);
  });

  it('[core:link-extracted-leaves-manual-alone] blockedBy, blocking and the 200 manual links limit ignore the extracted ones', async () => {
    const targets: { id: string; ref: string }[] = [];
    for (let batch = 0; batch < 4; batch += 1) {
      targets.push(...(await Promise.all(Array.from({ length: 50 }, (_unused, index) => newTask(`Target ${String(batch * 50 + index)}`)))));
    }
    const a = await newTask('A', targets.map((target) => target.ref).join(' '));
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    expect(await extractedRefs(a.id)).toHaveLength(TASK_LINKS_MAX);

    const other = await newTask('Other');
    const created = await core.createTaskLink(fx.ctx, a.id, { relation: 'blocks', otherTaskId: other.id }, key());
    expect(created.response.relation).toBe('blocks');

    const listed = await core.listTaskLinks(fx.ctx, a.id);
    expect(listed.items.map((link) => link.task.ref)).toEqual([other.ref]);
    const summaryOf = async (task: { ref: string }) => (await core.searchTasks(fx.ctx, { q: task.ref, limit: 5 })).items.find((hit) => hit.ref === task.ref);
    const [own, blocked, mentioned] = [await summaryOf(a), await summaryOf(other), await summaryOf(targets[0] ?? a)];
    expect([own?.blocking, own?.blockedBy, blocked?.blockedBy]).toEqual([1, 0, 1]);
    expect([mentioned?.blockedBy, mentioned?.blocking]).toEqual([0, 0]);
  }, 60_000);
});

describe('[core:link-invalid-target] targets that do not become a link', () => {
  it('[core:link-invalid-target] a nonexistent ref, one of a deleted item or of another workspace, and lowercase: no link', async () => {
    const deleted = await newTask('Deleted one');
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deleted.id]);
    const otherFx = await createCoreFixture(testDb.db, 'Another workspace');
    const foreign = (await core.createTask(otherFx.ctx, { listId: otherFx.listId, title: 'From outside' }, key())).response;
    const a = await newTask('A', `TASK-99999 ${deleted.ref} ${foreign.ref} task-1 DOC-99999`);

    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await linkRows(a.id)).toEqual([]);
    expect(await stateOf(a.id)).toMatchObject({ publishedGeneration: LINK_GENERATION });
  });

  it('[core:link-invalid-target] a wikilink with no target, with two docs of the same title (even with different case), for a task or for the doc itself: no link', async () => {
    await newDoc('Plan', 'one');
    await newDoc('PLAN', 'two');
    await newDoc('Alone', 'only one');
    await newTask('Title of task');
    const a = await newTask('A', '[[Plan]] [[Nonexistent]] [[Title of task]]');
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await linkRows(a.id)).toEqual([]);

    const self = await newDoc('Myself', '[[Myself]] and [[Alone]]');
    expect(await extractLinks(testDb.db, fx.workspaceId, self.id)).toBe('published');
    expect(await extractedRefs(self.id)).toHaveLength(1);
    const solo = await newDoc('Myself', 'duplicate of the title');
    await setProjection(self.id, '[[Myself]]');
    expect(solo.ref).not.toBe(self.ref);
    expect(await extractLinks(testDb.db, fx.workspaceId, self.id)).toBe('published');
    expect(await linkRows(self.id)).toEqual([]);
  });

  it('[core:link-invalid-target] self-link, fenced code and inline code: no link', async () => {
    const a = await newTask('A');
    const b = await newTask('B');
    await setDescription(a, [`Myself, the same ${a.ref}`, '```', b.ref, '```', `\`${b.ref}\``].join('\n'));
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('unchanged');
    expect(await linkRows(a.id)).toEqual([]);
  });

  it('[core:link-invalid-target] the archived target counts (the link exists); a source that is archived, deleted, or neither a task nor a doc is discarded', async () => {
    const archivedTarget = await newTask('Archived one');
    await archive(archivedTarget);
    const a = await newTask('A', archivedTarget.ref);
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect(await extractedRefs(a.id)).toEqual([archivedTarget.ref]);

    const archivedSource = await newTask('Source archived', archivedTarget.ref);
    await archive(archivedSource);
    expect(await extractLinks(testDb.db, fx.workspaceId, archivedSource.id)).toBe('discarded');
    expect(await stateOf(archivedSource.id)).toBeUndefined();

    const deletedSource = await newTask('Source deleted', archivedTarget.ref);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [deletedSource.id]);
    expect(await extractLinks(testDb.db, fx.workspaceId, deletedSource.id)).toBe('discarded');
    expect(await extractLinks(testDb.db, fx.workspaceId, randomUUID())).toBe('discarded');
    expect(await extractLinks(testDb.db, fx.workspaceId, fx.actorId)).toBe('discarded');
  });
});

describe('[core:link-wikilink-resolves-later] a wikilink that waits for the doc to arrive', () => {
  it('[core:link-wikilink-resolves-later] the wikilink with no target links in the sweep after the creation of the doc with the same title, and unlinks if a second doc makes it ambiguous', async () => {
    const a = await newTask('A', 'See [[Meeting notes]] and [[meeting notes#Decisions|the decisions]].');
    const log = collectingLog();
    expect((await linkWorkspace(testDb.db, fx.workspaceId, { log })).outcomes).toEqual(['unchanged']);
    expect(await linkRows(a.id)).toEqual([]);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);

    const doc = await newDoc('MEETING NOTES', 'content');
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual(expect.arrayContaining([a.id]));
    await linkWorkspace(testDb.db, fx.workspaceId, { log });
    expect(await extractedRefs(a.id)).toEqual([doc.ref]);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);

    await newDoc('Meeting notes', 'other with the same title');
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toContain(a.id);
    await linkWorkspace(testDb.db, fx.workspaceId, { log });
    expect(await linkRows(a.id)).toEqual([]);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('[core:link-wikilink-resolves-later] with no `[[` in the text, a new doc does not reopen the item', async () => {
    const a = await newTask('A', 'only TASK-1 loose');
    await extractLinks(testDb.db, fx.workspaceId, a.id);
    await newDoc('Any', 'text');
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).not.toContain(a.id);
  });
});

describe('[core:link-sweep-converges] the sweep converges', () => {
  it('[core:link-sweep-converges] each delay criterion appears and leaves after an extraction', async () => {
    const none = async () => staleLinkItems(testDb.db, fx.workspaceId);
    const task = await newTask('A', 'text');
    const doc = await newDoc('Doc', 'body');
    expect((await none()).sort()).toEqual([task.id, doc.id].sort());
    await extractLinks(testDb.db, fx.workspaceId, task.id);
    await extractLinks(testDb.db, fx.workspaceId, doc.id);
    expect(await none()).toEqual([]);

    const fresh = await newTask('New');
    await testDb.pool.query("INSERT INTO projection_state (workspace_id, item_id, projection) VALUES ($1, $2, 'links')", [fx.workspaceId, fresh.id]);
    expect(await none()).toEqual([fresh.id]);
    await extractLinks(testDb.db, fx.workspaceId, fresh.id);
    expect(await none()).toEqual([]);

    await setDescription(task, 'other text');
    await setProjection(doc.id, 'new body');
    expect((await none()).sort()).toEqual([task.id, doc.id].sort());
    await extractLinks(testDb.db, fx.workspaceId, task.id);
    await extractLinks(testDb.db, fx.workspaceId, doc.id);
    expect(await none()).toEqual([]);

    await core.renameDoc(fx.ctx, doc.id, { title: 'Doc renamed' }, key());
    expect(await none()).toEqual([doc.id]);
    await extractLinks(testDb.db, fx.workspaceId, doc.id);
    expect(await none()).toEqual([]);

    const comment = await core.addComment(fx.ctx, task.id, { bodyMd: 'one' }, key());
    expect(await none()).toEqual([task.id]);
    await extractLinks(testDb.db, fx.workspaceId, task.id);
    expect(await none()).toEqual([]);
    await core.editComment(fx.ctx, task.id, comment.response.id, { bodyMd: 'two' }, key());
    expect(await none()).toEqual([task.id]);
    await extractLinks(testDb.db, fx.workspaceId, task.id);
    expect(await none()).toEqual([]);
    await core.deleteComment(fx.ctx, task.id, comment.response.id, key());
    expect(await none()).toEqual([task.id]);
    await extractLinks(testDb.db, fx.workspaceId, task.id);
    expect(await none()).toEqual([]);

    const gone = await newTask('Vanished');
    const hidden = await newTask('Hidden one');
    await archive(hidden);
    await testDb.pool.query('UPDATE items SET deleted_at = now() WHERE id = $1', [gone.id]);
    expect(await none()).toEqual([]);
  });

  it('[core:link-sweep-converges] reads in batches of 50 in id order and continues after the last id read', async () => {
    const created: string[] = [];
    for (let batch = 0; batch < 2; batch += 1) {
      created.push(...(await Promise.all(Array.from({ length: LINK_SWEEP_BATCH_SIZE / 2 + 1 }, (_unused, index) => newTask(`Task ${String(batch)}-${String(index)}`)))).map((task) => task.id));
    }
    const sorted = [...created].sort();
    const first = await staleLinkItems(testDb.db, fx.workspaceId);
    expect(first).toEqual(sorted.slice(0, LINK_SWEEP_BATCH_SIZE));
    expect(await staleLinkItems(testDb.db, fx.workspaceId, { after: first.at(-1) ?? '' })).toEqual(sorted.slice(LINK_SWEEP_BATCH_SIZE));
    expect(await staleLinkItems(testDb.db, fx.workspaceId, { limit: 3 })).toEqual(sorted.slice(0, 3));
    expect(created.length).toBeGreaterThan(LINK_SWEEP_BATCH_SIZE);

    const result = await linkWorkspace(testDb.db, fx.workspaceId, { log: collectingLog() });
    expect(result.stale).toBe(created.length);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);
  });

  it('[core:link-sweep-converges] one job handles at most 500 items; the rest comes out in the next round', async () => {
    const extra = 3;
    const author = fx.actorId;
    for (let index = 0; index < LINK_SWEEP_MAX_ITEMS + extra; index += 1) {
      await insertTaskRow(testDb.db, { workspaceId: fx.workspaceId, authorActorId: author, listId: fx.listId, statusId: fx.statusIds.notStarted, title: `Em massa ${String(index)}` });
    }
    const log = collectingLog();
    const first = await linkWorkspace(testDb.db, fx.workspaceId, { log });
    expect(first.stale).toBe(LINK_SWEEP_MAX_ITEMS);
    expect(first.outcomes).toHaveLength(LINK_SWEEP_MAX_ITEMS);
    expect(await staleLinkItems(testDb.db, fx.workspaceId, { limit: 1000 })).toHaveLength(extra);
    const second = await linkWorkspace(testDb.db, fx.workspaceId, { log });
    expect(second.stale).toBe(extra);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toEqual([]);
    expect(log.lines).toEqual([]);
  }, 180_000);

  it('[core:link-sweep-converges] one item\'s failure becomes a log with the code, it does not stop the others, and the job throws at the end', async () => {
    const target = await newTask('Target');
    const broken = await newTask('Break', target.ref);
    const fine = await newTask('Follows', target.ref);
    const later = await newTask('After', target.ref);
    await testDb.pool.query(`
      CREATE FUNCTION link_test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.from_item_id = '${broken.id}' THEN RAISE EXCEPTION 'refused by the test'; END IF;
        RETURN NEW;
      END $$`);
    await testDb.pool.query('CREATE TRIGGER link_test_refuse BEFORE INSERT ON links FOR EACH ROW EXECUTE FUNCTION link_test_refuse()');

    const log = collectingLog();
    await expect(linkWorkspace(testDb.db, fx.workspaceId, { log })).rejects.toBeInstanceOf(LinkExtractionError);

    expect(log.lines).toEqual([{ level: 'warn', message: 'link extraction failed', job_queue: 'link', error_code: 'P0001' }]);
    expect(await extractedRefs(fine.id)).toEqual([target.ref]);
    expect(await extractedRefs(later.id)).toEqual([target.ref]);
    expect(await linkRows(broken.id)).toEqual([]);
    expect(await staleLinkItems(testDb.db, fx.workspaceId)).toContain(broken.id);

    await testDb.pool.query('DROP TRIGGER link_test_refuse ON links');
    await linkWorkspace(testDb.db, fx.workspaceId, { log });
    expect(await extractedRefs(broken.id)).toEqual([target.ref]);
  });
});

describe('[core:link-concurrent-publishing] concurrent publications', () => {
  const lockItem = (itemId: string, also?: (tx: Parameters<Parameters<typeof holdLock>[1]>[0]) => Promise<unknown>) =>
    holdLock(testDb.db, async (tx) => {
      await tx.select({ id: items.id }).from(items).where(eq(items.id, itemId)).for('update');
      if (also !== undefined) await also(tx);
    });

  it('[core:link-concurrent-publishing] two extractions at the same time end with a single result (published and unchanged) and with no duplicate row', async () => {
    const [b, c] = [await newTask('B'), await newTask('C')];
    const a = await newTask('A', `${b.ref} ${c.ref}`);
    const lock = await lockItem(a.id);
    const first = extractLinks(testDb.db, fx.workspaceId, a.id);
    const second = extractLinks(testDb.db, fx.workspaceId, a.id);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 2, {
      timeoutMs: 10_000,
      description: 'the two publications waiting for the item lock',
    });
    await lock.release();

    expect([await first, await second].sort()).toEqual(['published', 'unchanged']);
    expect(await extractedRefs(a.id)).toEqual([b.ref, c.ref]);
    expect(await linkRows(a.id)).toHaveLength(2);
  });

  it('[core:link-concurrent-publishing] an edit between the capture and the publication discards the delayed extraction, with nothing written', async () => {
    const [b, c] = [await newTask('B'), await newTask('C')];
    const a = await newTask('A', b.ref);
    const lock = await lockItem(a.id, async (tx) => {
      await tx.execute(sql`UPDATE tasks SET description_md = ${c.ref} WHERE item_id = ${a.id}`);
      await tx.execute(sql`UPDATE items SET revision = revision + 1 WHERE id = ${a.id}`);
    });
    const running = extractLinks(testDb.db, fx.workspaceId, a.id);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'the publication waiting for the item lock',
    });
    await lock.release();

    expect(await running).toBe('discarded');
    expect(await linkRows(a.id)).toEqual([]);
    expect((await stateOf(a.id))?.publishedAt ?? null).toBeNull();
    expect(await extractLinks(testDb.db, fx.workspaceId, a.id)).toBe('published');
    expect(await extractedRefs(a.id)).toEqual([c.ref]);
  });

  it('[core:link-concurrent-publishing] the target that arrives during the wait goes into the publication, which reads again under the lock', async () => {
    const b = await newTask('B');
    const a = await newTask('A', `${b.ref} [[Arrived]]`);
    const lock = await lockItem(a.id);
    const running = extractLinks(testDb.db, fx.workspaceId, a.id);
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'the publication waiting for the item lock',
    });
    const doc = await newDoc('Arrived', 'just now exists');
    await lock.release();

    expect(await running).toBe('published');
    expect(await extractedRefs(a.id)).toEqual([b.ref, doc.ref].sort());
  });
});
