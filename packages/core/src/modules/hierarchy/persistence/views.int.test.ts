import { ViewOptions, type View } from '@physalis/contracts';
import { activity, fieldDefs, lists, tags, views } from '@physalis/db';
import {
  createCoreFixture,
  createList,
  createView as insertView,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;

beforeAll(async () => {
  testDb = await openTestDb({ max: 30 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the views');
});

async function domainErrorOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const key = () => randomUUID();
const validation = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });
const notFound = (resource: string) => ({ kind: 'not_found', resource });
const REVISION_CONFLICT = { kind: 'conflict', reason: 'revision' };

const BASE = {
  version: 1,
  sort: 'manual',
  groupBy: 'status',
  columns: ['priority', 'due', 'tags'],
  priorities: [],
  types: [],
  showClosed: true,
  tagIds: [],
  cardFieldIds: [],
  query: '',
  filter: null,
};
const opts = (patch: Record<string, unknown> = {}): ViewOptions => ViewOptions.parse({ ...BASE, ...patch });

async function tag(ctx = fx.ctx, name = `Tag ${randomUUID().slice(0, 8)}`): Promise<string> {
  return (await core.createTag(ctx, { name, color: 'blue' }, key())).response.id;
}

async function field(type: 'dropdown' | 'text' = 'dropdown', ctx = fx.ctx, listIds: string[] = [fx.listId]): Promise<string> {
  const options = type === 'dropdown' ? [{ label: 'High', color: 'red' as const }] : [];
  return (await core.createField(ctx, { name: `Field ${randomUUID().slice(0, 8)}`, type, options, listIds }, key())).response.id;
}

async function create(name: string, options: ViewOptions = opts(), kind: 'list' | 'board' = 'list', listId = fx.listId): Promise<View> {
  return (await core.createView(fx.ctx, listId, { kind, name, options }, key())).response;
}

const viewRows = (listId = fx.listId) =>
  testDb.db
    .select()
    .from(views)
    .where(and(eq(views.workspaceId, fx.workspaceId), eq(views.listId, listId)))
    .orderBy(asc(views.createdAt), asc(views.id));

const activityCount = async () => (await workspaceSnapshot(testDb.db, fx.workspaceId)).activity;
const names = async (listId = fx.listId) => (await core.listViews(fx.ctx, listId)).items.map((item) => item.name);

describe('[core:view-crud] create, read, rename, save and delete', () => {
  it('[core:view-crud] create returns the view with revision 1 and the options as they were written, and the read lists by creation', async () => {
    const tagId = await tag();
    const fieldId = await field();
    const options = opts({ sort: 'due', groupBy: `field:${fieldId}`, columns: ['priority', `field:${fieldId}`], tagIds: [tagId], cardFieldIds: [fieldId], priorities: ['high', 'none'], types: ['bug'], showClosed: false, query: 'text' });

    const first = await create('First', options);
    const second = await create('Second', opts(), 'board');

    expect(first).toMatchObject({ kind: 'list', name: 'First', builtIn: false, revision: 1, options });
    expect(second).toMatchObject({ kind: 'board', name: 'Second', builtIn: false, revision: 1 });
    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([first, second]);
    expect(await core.listViews(fx.ctx, (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id)).toEqual({ items: [] });
  });

  it('[core:view-crud] the read puts the origin ones first ("List", then "Board") and the others by creation', async () => {
    await create('Common 1');
    const board = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts() }, key())).response;
    await create('Common 2');
    const list = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key())).response;

    const items = (await core.listViews(fx.ctx, fx.listId)).items;

    expect(items.map((item) => item.name)).toEqual(['List', 'Board', 'Common 1', 'Common 2']);
    expect(items.slice(0, 2)).toEqual([list, board]);
    expect(items.map((item) => item.builtIn)).toEqual([true, true, false, false]);
  });

  it('[core:view-crud] renaming and saving options raise the revision by 1 each, and deleting removes the row; no write records activity', async () => {
    const before = await activityCount();
    const created = await create('Original');

    const renamed = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: '  Renamed one  ' }, key())).response;
    const saved = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 2, options: opts({ sort: 'priority', query: 'x' }) }, key())).response;
    const both = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 3, name: 'Final', options: opts({ groupBy: 'tag' }) }, key())).response;

    expect(renamed).toMatchObject({ name: 'Renamed one', revision: 2, options: created.options });
    expect(saved).toMatchObject({ name: 'Renamed one', revision: 3, options: opts({ sort: 'priority', query: 'x' }) });
    expect(both).toMatchObject({ name: 'Final', revision: 4, options: opts({ groupBy: 'tag' }) });
    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([both]);

    const removed = await core.deleteView(fx.ctx, fx.listId, created.id, key());

    expect(removed.response).toEqual({ id: created.id });
    expect(await viewRows()).toEqual([]);
    expect(await activityCount()).toBe(before);
  });

  it('[core:view-crud] saving the same name and the same options does not change the row: the revision stays', async () => {
    const created = await create('Same', opts({ query: 'a' }));
    const [row] = await viewRows();

    const same = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'Same', options: opts({ query: 'a' }) }, key())).response;

    expect(same).toEqual(created);
    expect((await viewRows())[0]?.updatedAt).toEqual(row?.updatedAt);
  });

  it('[core:view-crud] a repeated name is accepted and the name goes to NFC', async () => {
    await create('Repeated');
    const second = await create('Repeated');
    const accent = await create('Café');

    expect(second.name).toBe('Repeated');
    expect(accent.name).toBe('Café');
    expect(await names()).toEqual(['Repeated', 'Repeated', 'Café']);
  });
});

describe('[core:view-origin] the origin view', () => {
  it('[core:view-origin] the first save creates the row ("List" or "Board", revision 1) and the next one requires the revision', async () => {
    const created = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ sort: 'due' }) }, key())).response;
    const board = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts() }, key())).response;

    expect(created).toMatchObject({ kind: 'list', name: 'List', builtIn: true, revision: 1, options: opts({ sort: 'due' }) });
    expect(board).toMatchObject({ kind: 'board', name: 'Board', builtIn: true, revision: 1 });

    const next = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 1, options: opts({ sort: 'priority' }) }, key())).response;
    expect(next).toMatchObject({ id: created.id, revision: 2, options: opts({ sort: 'priority' }) });
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 1, options: opts() }, key()))).toEqual(REVISION_CONFLICT);
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key()))).toEqual(REVISION_CONFLICT);
    expect((await viewRows()).filter((row) => row.builtIn)).toHaveLength(2);
  });

  it('[core:view-origin] expecting a revision when the row does not exist is conflict, and saving equal options does not raise the revision', async () => {
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 3, options: opts() }, key()))).toEqual(REVISION_CONFLICT);
    expect(await viewRows()).toEqual([]);

    await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key());
    const same = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 1, options: opts() }, key())).response;

    expect(same.revision).toBe(1);
  });

  it('[core:view-origin] two tabs creating the origin together end with one row and one conflict', async () => {
    const outcomes = await Promise.allSettled([
      core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ sort: 'due' }) }, key()),
      core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ sort: 'priority' }) }, key()),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason instanceof DomainFailure ? lost.reason.error : lost?.reason).toEqual(REVISION_CONFLICT);
    expect((await viewRows()).filter((row) => row.builtIn && row.kind === 'list')).toHaveLength(1);
  });

  it('[core:view-origin] the origin cannot be renamed nor deleted, but its options change through the update', async () => {
    const origin = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key())).response;

    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, origin.id, { expectedRevision: 1, name: 'Another' }, key()))).toEqual(validation(['viewId'], 'built_in_view'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, origin.id, { expectedRevision: 1, name: 'Another', options: opts() }, key()))).toEqual(validation(['viewId'], 'built_in_view'));
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, origin.id, key()))).toEqual(validation(['viewId'], 'built_in_view'));
    const updated = (await core.updateView(fx.ctx, fx.listId, origin.id, { expectedRevision: 1, options: opts({ sort: 'due' }) }, key())).response;

    expect(updated).toMatchObject({ name: 'List', builtIn: true, revision: 2, options: opts({ sort: 'due' }) });
  });
});

describe('[core:view-conflict] the expected revision', () => {
  it('[core:view-conflict] an old revision is conflict revision and writes nothing', async () => {
    const created = await create('View');
    await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, options: opts({ sort: 'due' }) }, key());
    const before = await viewRows();

    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'Old', options: opts({ sort: 'priority' }) }, key()))).toEqual(REVISION_CONFLICT);
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 9, name: 'Future' }, key()))).toEqual(REVISION_CONFLICT);

    expect(await viewRows()).toEqual(before);
  });

  it('[core:view-conflict] two saves with the same revision: one wins and the other conflicts', async () => {
    const created = await create('Contested');

    const outcomes = await Promise.allSettled([
      core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'A' }, key()),
      core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'B' }, key()),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const lost = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason instanceof DomainFailure ? lost.reason.error : lost?.reason).toEqual(REVISION_CONFLICT);
    expect((await viewRows())[0]?.revision).toBe(2);
  });
});

describe('[core:view-conflict] the revision checked again after the locks', () => {
  it('[core:view-conflict] the origin that changes between the read and the lock (the prune that got there first) is conflict revision, and nothing is written over it', async () => {
    const origin = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key())).response;
    const held = await holdLock(testDb.db, (tx) => tx.update(views).set({ revision: 2, options: opts({ sort: 'due' }) }).where(eq(views.id, origin.id)));
    const save = domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 1, options: opts({ sort: 'priority' }) }, key()));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= 1, { timeoutMs: 10_000, description: 'the save waits for the origin row' });
    await held.release();

    expect(await save).toEqual(REVISION_CONFLICT);
    const [row] = await viewRows();
    expect(row?.revision).toBe(2);
    expect(ViewOptions.parse(row?.options).sort).toBe('due');
  });
});

describe('[core:view-invalid] an invalid request writes nothing', () => {
  it('[core:view-invalid] each validation code appears at the right index', async () => {
    const tagId = await tag();
    const ghost = randomUUID();
    const text = await field('text');
    const origin = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key())).response;
    const target = await create('Target');
    const attempt = (options: ViewOptions) => domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'New', options }, key()));

    expect(await attempt(opts({ tagIds: [tagId, ghost] }))).toEqual(validation(['options', 'tagIds', 1], 'unknown_tag'));
    expect(await attempt(opts({ columns: ['priority', `field:${ghost}`] }))).toEqual(validation(['options', 'columns', 1], 'unknown_field'));
    expect(await attempt(opts({ cardFieldIds: [ghost] }))).toEqual(validation(['options', 'cardFieldIds', 0], 'unknown_field'));
    expect(await attempt(opts({ groupBy: `field:${ghost}` }))).toEqual(validation(['options', 'groupBy'], 'unknown_field'));
    expect(await attempt(opts({ groupBy: `field:${text}` }))).toEqual(validation(['options', 'groupBy'], 'invalid_group_by'));
    expect(await attempt(opts({ columns: ['due', 'due'] }))).toEqual(validation(['options', 'columns', 1], 'duplicate_value'));
    expect(await attempt(opts({ tagIds: [tagId, tagId] }))).toEqual(validation(['options', 'tagIds', 1], 'duplicate_value'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, target.id, { expectedRevision: 1 }, key()))).toEqual(validation([], 'empty_update'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, origin.id, { expectedRevision: 1, name: 'x' }, key()))).toEqual(validation(['viewId'], 'built_in_view'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, target.id, { expectedRevision: 1, options: opts({ tagIds: [ghost] }) }, key()))).toEqual(
      validation(['options', 'tagIds', 0], 'unknown_tag'),
    );
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts({ cardFieldIds: [ghost] }) }, key()))).toEqual(
      validation(['options', 'cardFieldIds', 0], 'unknown_field'),
    );
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: 1, options: opts({ tagIds: [ghost] }) }, key()))).toEqual(
      validation(['options', 'tagIds', 0], 'unknown_tag'),
    );
    expect(await domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: ' ', options: opts() }, key()))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(core.createView(fx.ctx, 'x', { kind: 'list', name: 'a', options: opts() }, key()))).toEqual(validation(['listId'], 'invalid_format'));
  });

  it('[core:view-invalid] one invalid item fails the whole request: nothing is written, not even the key', async () => {
    const tagId = await tag();
    const ghost = randomUUID();
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    await domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Mixed', options: opts({ tagIds: [tagId, ghost] }) }, 'key-stuck'));

    expect(await viewRows()).toEqual([]);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'key-stuck')).toEqual([]);
  });

  it('[core:view-invalid] a field that exists but is inactive in the list is accepted, in the grouping, the column and the card', async () => {
    const inactive = await field('dropdown', fx.ctx, []);

    const created = await create('Inactive', opts({ groupBy: `field:${inactive}`, columns: [`field:${inactive}`], cardFieldIds: [inactive] }));

    expect(created.options.groupBy).toBe(`field:${inactive}`);
  });

  it('[core:view-invalid] the list accepts 50 views (the origin ones count) and refuses the 51st, on creation and on the first save of the origin', async () => {
    for (let index = 0; index < 49; index += 1) await insertView(testDb.db, { workspaceId: fx.workspaceId, listId: fx.listId, options: opts() });
    const fiftieth = await create('Fiftieth');

    expect(fiftieth.revision).toBe(1);
    expect(await domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Too many', options: opts() }, key()))).toEqual(validation(['kind'], 'too_many_views'));
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key()))).toEqual(validation(['kind'], 'too_many_views'));
    expect(await viewRows()).toHaveLength(50);
    await core.deleteView(fx.ctx, fx.listId, fiftieth.id, key());
    expect((await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key())).response.builtIn).toBe(true);
  });
});

describe('[core:idempotent-view] the idempotency key', () => {
  it('[core:idempotent-view] repeating the key returns the stored response without a new write, in the four writes', async () => {
    const created = await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Only one', options: opts() }, 'creates-1');
    const createdAgain = await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Only one', options: opts() }, 'creates-1');
    const updated = await core.updateView(fx.ctx, fx.listId, created.response.id, { expectedRevision: 1, name: 'New' }, 'updates-1');
    const updatedAgain = await core.updateView(fx.ctx, fx.listId, created.response.id, { expectedRevision: 1, name: 'New' }, 'updates-1');
    const saved = await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts() }, 'origin-1');
    const savedAgain = await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts() }, 'origin-1');
    const removed = await core.deleteView(fx.ctx, fx.listId, created.response.id, 'deletes-1');
    const removedAgain = await core.deleteView(fx.ctx, fx.listId, created.response.id, 'deletes-1');

    expect([created.replayed, createdAgain.replayed, updated.replayed, updatedAgain.replayed, saved.replayed, savedAgain.replayed, removed.replayed, removedAgain.replayed]).toEqual([
      false,
      true,
      false,
      true,
      false,
      true,
      false,
      true,
    ]);
    expect(createdAgain.response).toEqual(created.response);
    expect(updatedAgain.response).toEqual(updated.response);
    expect(savedAgain.response).toEqual(saved.response);
    expect(removedAgain.response).toEqual(removed.response);
    expect(await names()).toEqual(['Board']);
  });

  it('[core:idempotent-view] another request with the same key is conflict idempotency, also with another view or another list', async () => {
    const a = await create('A');
    const b = await create('B');
    await core.updateView(fx.ctx, fx.listId, a.id, { expectedRevision: 1, name: 'A2' }, 'repeated');
    await core.deleteView(fx.ctx, fx.listId, b.id, 'deletes');
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;

    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, b.id, { expectedRevision: 1, name: 'A2' }, 'repeated'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, a.id, 'deletes'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    await core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Creates', options: opts() }, 'creates-another');
    expect(await domainErrorOf(core.createView(fx.ctx, otherList, { kind: 'list', name: 'Creates', options: opts() }, 'creates-another'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
  });
});

describe('[core:view-person-only] an agent neither reads nor writes views', () => {
  it('[core:view-person-only] an agent is forbidden on the read and on the four writes, without charging quota nor writing anything', async () => {
    const created = await create('From the person');
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const agentCtx = { ...fx.ctx, actorId: fx.agentActorId, sessionId: grant.sessionId };
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const rowsBefore = await viewRows();

    expect(await domainErrorOf(core.listViews(agentCtx, fx.listId))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.createView(agentCtx, fx.listId, { kind: 'list', name: 'x', options: opts() }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.updateView(agentCtx, fx.listId, created.id, { expectedRevision: 1, name: 'x' }, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.deleteView(agentCtx, fx.listId, created.id, key()))).toEqual({ kind: 'forbidden' });
    expect(await domainErrorOf(core.saveOriginView(agentCtx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key()))).toEqual({ kind: 'forbidden' });

    expect(await viewRows()).toEqual(rowsBefore);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
  });

  it('[core:view-person-only] an actor from another workspace is forbidden', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Another workspace of the views');

    expect(await domainErrorOf(core.listViews({ ...fx.ctx, actorId: foreign.actorId }, fx.listId))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:view-archived-list] archived list', () => {
  it('[core:view-archived-list] is not_found of list on the read and on the writes, and the view comes back with the list restored', async () => {
    const created = await create('Saved');
    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, fx.listId));

    expect(await domainErrorOf(core.listViews(fx.ctx, fx.listId))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'x', options: opts() }, key()))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, name: 'x' }, key()))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, created.id, key()))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts() }, key()))).toEqual(notFound('list'));
    expect(await viewRows()).toHaveLength(1);

    await testDb.db.update(lists).set({ archivedAt: null }).where(eq(lists.id, fx.listId));

    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([created]);
  });
});

describe('[core:view-other-workspace] nothing crosses workspaces or lists', () => {
  it('[core:view-other-workspace] a list from another workspace is not_found of list, and a view from another list is not_found of view', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Foreign workspace of the views');
    const foreignView = (await core.createView(foreign.ctx, foreign.listId, { kind: 'list', name: 'Unrelated', options: opts() }, key())).response;
    const mine = await create('Mine');
    const sibling = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const siblingView = await create('From the sibling', opts(), 'list', sibling);

    expect(await domainErrorOf(core.listViews(fx.ctx, foreign.listId))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.createView(fx.ctx, foreign.listId, { kind: 'list', name: 'x', options: opts() }, key()))).toEqual(notFound('list'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, foreignView.id, { expectedRevision: 1, name: 'x' }, key()))).toEqual(notFound('view'));
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, foreignView.id, key()))).toEqual(notFound('view'));
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, siblingView.id, { expectedRevision: 1, name: 'x' }, key()))).toEqual(notFound('view'));
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, siblingView.id, key()))).toEqual(notFound('view'));
    expect(await domainErrorOf(core.deleteView(fx.ctx, fx.listId, randomUUID(), key()))).toEqual(notFound('view'));
    expect(await names(sibling)).toEqual(['From the sibling']);
    expect((await core.listViews(foreign.ctx, foreign.listId)).items).toEqual([foreignView]);
    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([mine]);
  });

  it('[core:view-other-workspace] a tag and a field from another workspace are unknown_tag and unknown_field, the same as for an id that does not exist', async () => {
    const foreign = await createCoreFixture(testDb.db, 'Foreign workspace of the references');
    const foreignTag = await tag(foreign.ctx);
    const foreignField = await field('dropdown', foreign.ctx, [foreign.listId]);
    const attempt = (options: ViewOptions) => domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'x', options }, key()));

    expect(await attempt(opts({ tagIds: [foreignTag] }))).toEqual(validation(['options', 'tagIds', 0], 'unknown_tag'));
    expect(await attempt(opts({ cardFieldIds: [foreignField] }))).toEqual(validation(['options', 'cardFieldIds', 0], 'unknown_field'));
    expect(await attempt(opts({ groupBy: `field:${foreignField}` }))).toEqual(validation(['options', 'groupBy'], 'unknown_field'));
    expect(await viewRows()).toEqual([]);
  });
});

describe('[core:view-prune-tag] deleting the tag prunes the views', () => {
  it('[core:view-prune-tag] removes the id from tagIds of the views that cite it (origin and common, from several lists), raises the revision only of those and writes no activity on them', async () => {
    const doomed = await tag();
    const kept = await tag();
    const otherList = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
    const origin = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ tagIds: [doomed, kept], groupBy: 'tag' }) }, key())).response;
    const common = await create('Common', opts({ tagIds: [kept, doomed] }));
    const elsewhere = await create('In another list', opts({ tagIds: [doomed] }), 'board', otherList);
    const untouched = await create('Without the tag', opts({ tagIds: [kept] }));
    const grouped = await create('Groups by tag', opts({ groupBy: 'tag' }));
    const before = await activityCount();

    await core.deleteTag(fx.ctx, doomed, key());

    const read = async (listId: string) => (await core.listViews(fx.ctx, listId)).items;
    const byName = new Map([...(await read(fx.listId)), ...(await read(otherList))].map((view) => [view.name, view]));
    expect(byName.get('List')).toMatchObject({ id: origin.id, revision: 2, options: opts({ tagIds: [kept], groupBy: 'tag' }) });
    expect(byName.get('Common')).toMatchObject({ id: common.id, revision: 2, options: opts({ tagIds: [kept] }) });
    expect(byName.get('In another list')).toMatchObject({ id: elsewhere.id, revision: 2, options: opts({ tagIds: [] }) });
    expect(byName.get('Without the tag')).toEqual(untouched);
    expect(byName.get('Groups by tag')).toEqual(grouped);
    expect(await activityCount()).toBe(before + 1);
    const rows = await testDb.db.select({ operation: activity.operation }).from(activity).where(eq(activity.workspaceId, fx.workspaceId));
    expect(rows.filter((row) => row.operation.includes('view'))).toEqual([]);
  });

  it('[core:view-prune-tag] a tab with the old revision gets conflict when saving the pruned view', async () => {
    const doomed = await tag();
    const view = await create('With tag', opts({ tagIds: [doomed] }));

    await core.deleteTag(fx.ctx, doomed, key());

    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, view.id, { expectedRevision: 1, name: 'Old' }, key()))).toEqual(REVISION_CONFLICT);
  });
});

describe('[core:view-prune-field] deleting the field prunes the views', () => {
  it('[core:view-prune-field] removes the column, the card field and the grouping (it goes back to status) and leaves the rest', async () => {
    const doomed = await field();
    const kept = await field();
    const origin = (
      await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts({ cardFieldIds: [doomed, kept], groupBy: `field:${doomed}` }) }, key())
    ).response;
    const common = await create('Common', opts({ columns: ['priority', `field:${doomed}`, `field:${kept}`], groupBy: `field:${kept}` }));
    const untouched = await create('Intact', opts({ columns: [`field:${kept}`], cardFieldIds: [kept], groupBy: 'priority' }));
    const before = await activityCount();

    await core.deleteField(fx.ctx, doomed, key());

    const byName = new Map((await core.listViews(fx.ctx, fx.listId)).items.map((view) => [view.name, view]));
    expect(byName.get('Board')).toMatchObject({ id: origin.id, revision: 2, options: opts({ cardFieldIds: [kept], groupBy: 'status' }) });
    expect(byName.get('Common')).toMatchObject({ id: common.id, revision: 2, options: opts({ columns: ['priority', `field:${kept}`], groupBy: `field:${kept}` }) });
    expect(byName.get('Intact')).toEqual(untouched);
    expect(await activityCount()).toBe(before + 1);
  });

  it('[core:view-prune-field] deactivating the field in the list and removing an option do not touch the view', async () => {
    const fieldId = await field();
    const view = await create('Keeps the field', opts({ columns: [`field:${fieldId}`], cardFieldIds: [fieldId], groupBy: `field:${fieldId}` }));

    await core.updateField(fx.ctx, fieldId, { listIds: [] }, key());
    await core.updateField(fx.ctx, fieldId, { options: [{ label: 'New', color: 'blue' }] }, key());

    expect((await core.listViews(fx.ctx, fx.listId)).items).toEqual([view]);
  });
});

describe('[core:view-prune-concurrent] saving the view while the tag or the field is deleted', () => {
  const holdView = (viewId: string) => holdLock(testDb.db, (tx) => tx.select({ id: views.id }).from(views).where(eq(views.id, viewId)).for('update'));
  const waiting = (total: number, description: string) => waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) >= total, { timeoutMs: 10_000, description });

  const kinds = [
    {
      name: 'tag',
      make: tag,
      cite: (id: string) => opts({ tagIds: [id] }),
      cites: (options: ViewOptions, id: string) => options.tagIds.some((item) => item === id),
      remove: (id: string) => core.deleteTag(fx.ctx, id, key()),
      unknown: validation(['options', 'tagIds', 0], 'unknown_tag'),
    },
    {
      name: 'custom field',
      make: () => field(),
      cite: (id: string) => opts({ cardFieldIds: [id] }),
      cites: (options: ViewOptions, id: string) => options.cardFieldIds.some((item) => item === id),
      remove: (id: string) => core.deleteField(fx.ctx, id, key()),
      unknown: validation(['options', 'cardFieldIds', 0], 'unknown_field'),
    },
  ] as const;

  for (const kind of kinds) {
    it(`[core:view-prune-concurrent] ${kind.name}: the delete arrives first, and the save becomes unknown, with no dead id or database error`, async () => {
      const id = await kind.make();
      const citing = await create('Cites', kind.cite(id));
      const held = await holdView(citing.id);
      const removal = kind.remove(id);
      await waiting(1, 'the deletion waits for the locked view');
      const save = domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'New', options: kind.cite(id) }, key()));
      await waiting(2, 'the save waits for the deletion');
      await held.release();

      await removal;
      expect(await save).toEqual(kind.unknown);
      const rows = await viewRows();
      expect(rows.map((row) => row.name)).toEqual(['Cites']);
      expect(rows.every((row) => !kind.cites(ViewOptions.parse(row.options), id))).toBe(true);
    });

    it(`[core:view-prune-concurrent] ${kind.name}: the save arrives first, the delete waits and prunes the saved view, with no dead id or database error`, async () => {
      const id = await kind.make();
      const target = await create('Target');
      const held = await holdView(target.id);
      const save = core.updateView(fx.ctx, fx.listId, target.id, { expectedRevision: 1, options: kind.cite(id) }, key());
      await waiting(1, 'the save waits for the locked view');
      const removal = kind.remove(id);
      await waiting(2, 'the deletion waits for the save');
      await held.release();

      expect((await save).response.revision).toBe(2);
      await removal;
      const [row] = await viewRows();
      expect(row?.revision).toBe(3);
      expect(kind.cites(ViewOptions.parse(row?.options), id)).toBe(false);
      expect(await testDb.db.select({ id: tags.id }).from(tags).where(eq(tags.id, id))).toEqual([]);
      expect(await testDb.db.select({ id: fieldDefs.id }).from(fieldDefs).where(eq(fieldDefs.id, id))).toEqual([]);
    });
  }
});

describe('[core:filter-in-saved-view] the advanced filter in the saved view', () => {
  const UNKNOWN_ID = '019a0000-0000-7000-8000-00000000dead';
  const filterOf = (tagId: string, fieldId: string) => ({
    kind: 'group',
    id: 'root',
    combinator: 'and',
    children: [
      { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
      {
        kind: 'group',
        id: 'b',
        combinator: 'or',
        children: [
          { kind: 'condition', id: 'c', field: 'tag', operator: 'in', value: [tagId] },
          { kind: 'condition', id: 'd', field: `field:${fieldId}`, operator: 'contains', value: 'text' },
          { kind: 'condition', id: 'e', field: 'due', operator: 'overdue', value: null },
          { kind: 'condition', id: 'f', field: 'title', operator: 'contains', value: '' },
        ],
      },
    ],
  });

  it('[core:filter-in-saved-view] creating and saving (common and origin view, "List" and "Board") with a nested filter returns the same filter, on creation and on the read', async () => {
    const tagId = await tag();
    const fieldId = await field('text');
    const filter = filterOf(tagId, fieldId);

    const created = await create('With filter', opts({ filter }));
    const origin = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ filter }) }, key())).response;
    const board = (await core.saveOriginView(fx.ctx, fx.listId, { kind: 'board', expectedRevision: null, options: opts({ filter }) }, key())).response;

    for (const view of [created, origin, board]) expect(view.options.filter).toEqual(filter);
    const read = (await core.listViews(fx.ctx, fx.listId)).items;
    expect(read.map((view) => view.options.filter)).toEqual([filter, filter, filter]);
    const [row] = await viewRows().then((rows) => rows.filter((candidate) => candidate.name === 'With filter'));
    expect(ViewOptions.parse(row?.options).filter).toEqual(filter);
  });

  it('[core:filter-in-saved-view] changing the filter (including to null) raises the revision; repeating the same one does not', async () => {
    const filter = filterOf(await tag(), await field('text'));
    const created = await create('Swap', opts({ filter }));

    const same = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, options: opts({ filter }) }, key())).response;
    expect(same.revision).toBe(1);
    const cleared = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, options: opts({ filter: null }) }, key())).response;
    expect(cleared).toMatchObject({ revision: 2, options: { filter: null } });
    const set = (await core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 2, options: opts({ filter }) }, key())).response;
    expect(set).toMatchObject({ revision: 3 });
    expect(set.options.filter).toEqual(filter);
  });

  it('[core:filter-in-saved-view] an invalid filter is validation on options.filter, without writing the view nor the key; the filter ids are not checked', async () => {
    const created = await create('Target');
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);
    const broken = { kind: 'group', id: 'r', combinator: 'and', children: [{ kind: 'condition', id: 'a', field: 'title', operator: 'in', value: ['x'] }] };
    const path = ['options', 'filter', 'children', 0, 'operator'];

    expect(await domainErrorOf(core.createView(fx.ctx, fx.listId, { kind: 'list', name: 'Broken', options: opts({ filter: broken }) }, key()))).toEqual(
      validation(path, 'invalid_operator'),
    );
    expect(await domainErrorOf(core.updateView(fx.ctx, fx.listId, created.id, { expectedRevision: 1, options: opts({ filter: broken }) }, key()))).toEqual(
      validation(path, 'invalid_operator'),
    );
    expect(await domainErrorOf(core.saveOriginView(fx.ctx, fx.listId, { kind: 'list', expectedRevision: null, options: opts({ filter: broken }) }, key()))).toEqual(
      validation(path, 'invalid_operator'),
    );
    expect(await names()).toEqual(['Target']);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);

    const dead = filterOf(UNKNOWN_ID, UNKNOWN_ID);
    expect((await create('Dead ids', opts({ filter: dead }))).options.filter).toEqual(dead);
  });

  it('[core:filter-in-saved-view] deleting the tag or field cited in the filter does not change the filter nor raise the revision because of it', async () => {
    const tagId = await tag();
    const fieldId = await field('text');
    const filter = filterOf(tagId, fieldId);
    const created = await create('Cites in the filter', opts({ filter }));
    const withBoth = await create('Cites in two', opts({ filter, tagIds: [tagId] }));

    await core.deleteTag(fx.ctx, tagId, key());
    await core.deleteField(fx.ctx, fieldId, key());

    const items = new Map((await core.listViews(fx.ctx, fx.listId)).items.map((view) => [view.name, view]));
    expect(items.get('Cites in the filter')).toEqual(created);
    expect(items.get('Cites in two')).toMatchObject({ id: withBoth.id, revision: 2, options: { tagIds: [] } });
    expect(items.get('Cites in two')?.options.filter).toEqual(filter);
  });
});
