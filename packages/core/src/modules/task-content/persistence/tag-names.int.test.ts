import { ExecutionContext, Tag } from '@physalis/contracts';
import { activity, itemTags, tags } from '@physalis/db';
import {
  createCoreFixture,
  createTag,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';
import { ensureTagIdsByName } from './tag-names.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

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
  fx = await createCoreFixture(testDb.db, 'Workspace of the tags by name');
});

const key = () => `tag-${randomUUID()}`;
const space = () => ({ kind: 'space', id: fx.spaceId }) as const;

async function workspaceTags() {
  return testDb.db.select({ id: tags.id, name: tags.name, color: tags.color }).from(tags).where(eq(tags.workspaceId, fx.workspaceId)).orderBy(asc(tags.createdAt), asc(tags.id));
}

async function namesOf(itemId: string): Promise<string[]> {
  const rows = await testDb.db
    .select({ name: tags.name, position: itemTags.position })
    .from(itemTags)
    .innerJoin(tags, and(eq(tags.workspaceId, itemTags.workspaceId), eq(tags.id, itemTags.tagId)))
    .where(and(eq(itemTags.workspaceId, fx.workspaceId), eq(itemTags.itemId, itemId)))
    .orderBy(asc(itemTags.position));
  expect(rows.map((row) => row.position)).toEqual(rows.map((_, index) => index));
  return rows.map((row) => row.name);
}

describe('[core:tags-by-name] tags by name at creation', () => {
  it('[core:tags-by-name] the task matches the existing tag ignoring case and creates the missing ones in gray, in the requested order', async () => {
    const existing = await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Brain', color: 'blue' });

    const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Task', tags: ['mcp', 'BRAIN', 'v1 plan'] }, key());

    expect(await namesOf(response.id)).toEqual(['mcp', 'Brain', 'v1 plan']);
    const all = await workspaceTags();
    expect(all.map((tag) => [tag.name, tag.color])).toEqual([
      ['Brain', 'blue'],
      ['mcp', 'gray'],
      ['v1 plan', 'gray'],
    ]);
    expect(all[0]?.id).toBe(existing.id);
    expect((await core.listTaskTags(fx.ctx, response.ref)).items.map((tag) => tag.name)).toEqual(['mcp', 'Brain', 'v1 plan']);
  });

  it('[core:tags-by-name] the doc receives the tags in the requested order, without repeats (a repeat ignores the case)', async () => {
    const { response } = await core.createDoc(fx.ctx, { title: 'Note', location: space(), tags: ['b', 'a', 'B', 'A', 'c'] }, key());
    expect(await namesOf(response.id)).toEqual(['b', 'a', 'c']);
    expect((await workspaceTags()).map((tag) => tag.name).sort()).toEqual(['a', 'b', 'c']);
  });

  it('[core:tags-by-name] each created tag writes the workspace\'s create_tag activity, with the agent\'s trace and session; an existing one does not', async () => {
    await createTag(testDb.db, { workspaceId: fx.workspaceId, name: 'Old' });
    const agent = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const traceId = '4bf92f3577b34da6a3ce929d0e0e4736';

    await core.createAgentDoc({ ...agent.ctx, traceId }, { title: 'Note', location: space(), tags: ['Old', 'New', 'Other'] }, key());
    await core.createTask(fx.ctx, { listId: fx.listId, title: 'From the person', tags: ['From the person'] }, key());

    const entries = await testDb.db
      .select({ actorId: activity.actorId, itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision, traceId: activity.traceId, sessionId: activity.sessionId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_tag')))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(entries.map((entry) => Tag.parse(entry.after).name)).toEqual(['New', 'Other', 'From the person']);
    expect(entries.map((entry) => [entry.actorId, entry.sessionId, entry.traceId])).toEqual([
      [fx.agentActorId, agent.sessionId, traceId],
      [fx.agentActorId, agent.sessionId, traceId],
      [fx.actorId, null, null],
    ]);
    expect(entries[0]).toMatchObject({ itemId: null, before: null, revision: null, after: { color: 'gray' } });
  });

  it('[core:tags-by-name] two concurrent creations with the same new name end with a single tag, applied to both', async () => {
    const results = await Promise.all([
      core.createTask(fx.ctx, { listId: fx.listId, title: 'One', tags: ['race'] }, key()),
      core.createDoc(fx.ctx, { title: 'Two', location: space(), tags: ['RACE'] }, key()),
      core.createTask(fx.ctx, { listId: fx.listId, title: 'Three', tags: ['Race'] }, key()),
    ]);

    expect(await workspaceTags()).toHaveLength(1);
    for (const result of results) expect(await namesOf(result.response.id)).toHaveLength(1);
    const [created] = await testDb.db.select().from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_tag')));
    expect(created).toBeDefined();
  });

  it('[core:tags-by-name] ensureTagIdsByName does not repeat the id when two names fall on the same tag', async () => {
    const ids = await inTransaction(testDb.db, (tx) => ensureTagIdsByName(tx, ExecutionContext.parse({ workspaceId: fx.workspaceId, actorId: fx.actorId }), ['Dup', 'dup', 'DUP', 'Other'], { traceId: null, sessionId: null }));
    expect(ids).toHaveLength(2);
    expect((await workspaceTags()).map((tag) => tag.name)).toEqual(['Dup', 'Other']);
  });

  it('[core:tags-by-name] the transaction that loses the race for the same name waits for the other to commit, does not create the tag again and uses the one the other created', async () => {
    const context = ExecutionContext.parse({ workspaceId: fx.workspaceId, actorId: fx.actorId });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstId = '';
    const first = inTransaction(testDb.db, async (tx) => {
      [firstId = ''] = await ensureTagIdsByName(tx, context, ['Race'], { traceId: null, sessionId: null });
      await gate;
    });
    await waitFor(() => firstId !== '', { timeoutMs: 20_000, description: 'the first transaction creates the tag' });
    const second = inTransaction(testDb.db, (tx) => ensureTagIdsByName(tx, context, ['race'], { traceId: null, sessionId: null }));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, { timeoutMs: 20_000, description: 'the second transaction waits for the first' });
    release();
    await first;

    expect(await second).toEqual([firstId]);
    expect(await workspaceTags()).toEqual([expect.objectContaining({ id: firstId, name: 'Race' })]);
    const created = await testDb.db.select().from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.operation, 'create_tag')));
    expect(created).toHaveLength(1);
  });

  it('[core:tags-by-name] the duplicate by origin neither applies nor creates a tag; the tag with an invalid name refuses everything', async () => {
    const source = { system: 'obsidian', account: 'Vault', externalId: 'Note.md' } as const;
    const first = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source, tags: ['first'] }, key());

    const again = await core.createDoc(fx.ctx, { title: 'Note', location: space(), source, tags: ['second', 'third'] }, key());

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await namesOf(first.response.id)).toEqual(['first']);
    expect((await workspaceTags()).map((tag) => tag.name)).toEqual(['first']);

    expect(await domainErrorOf(core.createTask(fx.ctx, { listId: fx.listId, title: 'Invalid', tags: ['good', 'bad\u0000'] }, key()))).toEqual({
      kind: 'validation',
      issues: [{ path: ['tags', '1'], code: 'invalid_character' }],
    });
    expect((await workspaceTags()).map((tag) => tag.name)).toEqual(['first']);
  });

  it('[core:tags-by-name] creating without tags does not touch any tag', async () => {
    const { response } = await core.createTask(fx.ctx, { listId: fx.listId, title: 'Without tags', tags: [] }, key());
    expect(await namesOf(response.id)).toEqual([]);
    expect(await workspaceTags()).toEqual([]);
  });
});
