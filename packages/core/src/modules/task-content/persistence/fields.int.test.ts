import { FieldDef } from '@physalis/contracts';
import { activity, fieldDefs, fieldLists, fieldOptions, fieldValues, lists } from '@physalis/db';
import {
  archiveTask,
  createCoreFixture,
  createField as insertField,
  createList,
  createTaskViaCore,
  deleteTask,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  setFieldValue,
  waitFor,
  waitingSessions,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { DatabaseError } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { isNameTakenViolation } from '../../../shared/persistence/index.ts';
import { PersistenceError } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let secondListId: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  await testDb.pool.query(`
    CREATE FUNCTION test_fail_field_update() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.name LIKE 'failure%' THEN
        RAISE EXCEPTION 'failure caused when changing the name' USING ERRCODE = 'P0001';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER test_fail_field_update BEFORE UPDATE ON field_defs FOR EACH ROW EXECUTE FUNCTION test_fail_field_update();
  `);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the fields');
  secondListId = (await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id;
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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('should refuse');
}

const key = () => randomUUID();
const validation = (path: (string | number)[], code: string) => ({ kind: 'validation', issues: [{ path, code }] });
const NAME_TAKEN = validation(['name'], 'name_taken');

const fieldActivity = (workspaceId = fx.workspaceId) =>
  testDb.db
    .select({ operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after, revision: activity.revision, actorId: activity.actorId })
    .from(activity)
    .where(and(eq(activity.workspaceId, workspaceId), isNull(activity.itemId)))
    .orderBy(asc(activity.createdAt), asc(activity.id));

const fieldNames = (workspaceId = fx.workspaceId) =>
  testDb.db.select({ name: fieldDefs.name }).from(fieldDefs).where(eq(fieldDefs.workspaceId, workspaceId)).orderBy(asc(fieldDefs.createdAt), asc(fieldDefs.id));

const valueRows = (fieldId: string) =>
  testDb.db
    .select({ itemId: fieldValues.itemId, optionId: fieldValues.optionId, valueText: fieldValues.valueText })
    .from(fieldValues)
    .where(eq(fieldValues.fieldId, fieldId))
    .orderBy(asc(fieldValues.itemId));

async function task(title = 'Task', overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

const text = (name: string, listIds: string[] = []) => ({ name, type: 'text' as const, options: [], listIds });
const dropdown = (name: string, labels: string[], listIds: string[] = []) => ({
  name,
  type: 'dropdown' as const,
  options: labels.map((label) => ({ label, color: 'blue' as const })),
  listIds,
});

describe('[core:field-crud] create, list and edit', () => {
  it('[core:field-crud] creates the four types, lists by creation with the options in order and the lists, and writes one workspace activity per write', async () => {
    const created = await core.createField({ ...fx.ctx, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }, text('  Client ', [fx.listId, secondListId]), key());
    const number = await core.createField(fx.ctx, { name: 'Hours', type: 'number', options: [], listIds: [] }, key());
    const date = await core.createField(fx.ctx, { name: 'Delivery expected', type: 'date', options: [], listIds: [secondListId] }, key());
    const select = await core.createField(
      fx.ctx,
      { name: 'Urgency', type: 'dropdown', options: [{ label: ' High ', color: 'red' }, { label: 'Medium', color: 'orange' }, { label: 'Low', color: 'green' }], listIds: [fx.listId] },
      key(),
    );

    expect(created.replayed).toBe(false);
    expect(created.response).toMatchObject({ name: 'Client', type: 'text', options: [], listIds: [fx.listId, secondListId] });
    expect(select.response.options.map((option) => [option.label, option.color])).toEqual([['High', 'red'], ['Medium', 'orange'], ['Low', 'green']]);
    expect(await core.listFields(fx.ctx)).toEqual({
      items: [created.response, number.response, date.response, select.response].map((field) => ({ ...field, taskCount: 0 })),
    });
    const rows = await fieldActivity();
    expect(rows.map((row) => row.operation)).toEqual(['create_field', 'create_field', 'create_field', 'create_field']);
    expect(rows.map((row) => row.after)).toEqual([created.response, number.response, date.response, select.response]);
    for (const row of rows) expect(row).toMatchObject({ itemId: null, before: null, revision: null, actorId: fx.actorId });
    const stored = await testDb.pool.query<{ trace_id: string | null }>(`SELECT trace_id FROM activity WHERE workspace_id = $1 AND operation = 'create_field' ORDER BY created_at, id LIMIT 1`, [fx.workspaceId]);
    expect(stored.rows[0]?.trace_id).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
  });

  it('[core:field-crud] taskCount counts the visible tasks with a value (subtasks and closed ones included), without the archived and deleted ones, even with the field inactive in their list', async () => {
    const counted = (await core.createField(fx.ctx, text('Client'), key())).response;
    const empty = (await core.createField(fx.ctx, text('No value', [fx.listId]), key())).response;
    const parent = await task('Parent');
    const child = await task('Child', { parentTaskId: parent.id });
    const closed = await task('Closed one', { statusId: fx.statusIds.closed });
    const archived = await task('Archived one');
    const deleted = await task('Deleted one');
    for (const item of [parent, child, closed, archived, deleted]) await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: item.id, fieldId: counted.id, fieldType: 'text' });
    await archiveTask(testDb.db, archived.id);
    await deleteTask(testDb.db, deleted.id);

    expect((await core.listFields(fx.ctx)).items).toEqual([
      { ...counted, taskCount: 3 },
      { ...empty, taskCount: 0 },
    ]);
  });

  it('[core:field-crud] renames and changes the lists, each with its own activity (before and after of only what changed), and returns the field as it stands', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['High', 'Low'], [fx.listId]), key())).response;
    const [high, low] = created.options;
    if (high === undefined || low === undefined) throw new Error('options missing');

    const renamed = await core.updateField(fx.ctx, created.id, { name: ' Priority of the client ' }, key());
    const options = await core.updateField(fx.ctx, created.id, { options: [{ id: high.id, label: 'Very high', color: 'red' }, { id: low.id, label: 'Low', color: 'blue' }] }, key());
    const swapped = await core.updateField(fx.ctx, created.id, { listIds: [secondListId] }, key());
    const several = await core.updateField(fx.ctx, created.id, { name: 'Urgency', listIds: [fx.listId, secondListId] }, key());

    expect(renamed.response).toEqual({ ...created, name: 'Priority of the client' });
    expect(options.response.options.map((option) => [option.id, option.label, option.color])).toEqual([[high.id, 'Very high', 'red'], [low.id, 'Low', 'blue']]);
    expect(swapped.response.listIds).toEqual([secondListId]);
    expect(several.response).toMatchObject({ name: 'Urgency', listIds: [secondListId, fx.listId] });
    const [, ...updates] = await fieldActivity();
    expect(updates.map((row) => row.operation)).toEqual(['update_field', 'update_field', 'update_field', 'update_field']);
    expect(updates[0]).toMatchObject({ itemId: null, revision: null, before: { id: created.id, name: 'Urgency' }, after: { id: created.id, name: 'Priority of the client' } });
    expect(updates[1]?.before).toEqual({ id: created.id, options: [{ id: high.id, label: 'High', color: 'blue' }, { id: low.id, label: 'Low', color: 'blue' }] });
    expect(updates[1]?.after).toEqual({ id: created.id, options: [{ id: high.id, label: 'Very high', color: 'red' }, { id: low.id, label: 'Low', color: 'blue' }] });
    expect(updates[2]).toMatchObject({ before: { id: created.id, listIds: [fx.listId] }, after: { id: created.id, listIds: [secondListId] } });
    expect(updates[3]?.after).toMatchObject({ id: created.id, name: 'Urgency' });
    expect(updates[3]?.after).toMatchObject({ listIds: several.response.listIds });
  });

  it('[core:field-crud] swapping one list for another (same number of lists) and the same set in another order are told apart in the activity', async () => {
    const created = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;
    await core.updateField(fx.ctx, created.id, { listIds: [secondListId] }, key());
    const before = (await fieldActivity()).length;

    await core.updateField(fx.ctx, created.id, { listIds: [secondListId, secondListId] }, key());

    expect((await fieldActivity()).length).toBe(before);
    expect((await fieldActivity()).at(-1)).toMatchObject({ before: { listIds: [fx.listId] }, after: { listIds: [secondListId] } });
  });

  it('[core:field-crud] a change with no effect (the same name, the same options and lists) only stores the response, with no activity', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['High'], [fx.listId]), key())).response;
    const [option] = created.options;
    const before = await fieldActivity();

    const same = await core.updateField(fx.ctx, created.id, { name: 'Urgency', options: [{ id: option?.id, label: 'High', color: 'blue' }], listIds: [fx.listId] }, 'no-effect');

    expect(same).toEqual({ response: created, replayed: false });
    expect(await fieldActivity()).toEqual(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'no-effect')).toHaveLength(1);
  });

  it('[core:field-crud] validations: an empty request is empty_changes, an invalid id is validation on fieldId, a nonexistent field is not_found, and the per-type option rules apply on edit', async () => {
    const select = (await core.createField(fx.ctx, dropdown('Urgency', ['High']), key())).response;
    const plain = (await core.createField(fx.ctx, text('Client'), key())).response;
    const missing = '019a0000-0000-7000-8000-00000000dead';

    expect(await domainErrorOf(core.updateField(fx.ctx, select.id, {}, key()))).toEqual(validation([], 'empty_changes'));
    expect(await domainErrorOf(core.updateField(fx.ctx, 'x', { name: 'a' }, key()))).toEqual(validation(['fieldId'], 'invalid_format'));
    expect(await domainErrorOf(core.updateField(fx.ctx, missing, { name: 'a' }, key()))).toEqual({ kind: 'not_found', resource: 'field' });
    expect(await domainErrorOf(core.updateField(fx.ctx, select.id, { options: [] }, key()))).toEqual(validation(['options'], 'options_required'));
    expect(await domainErrorOf(core.updateField(fx.ctx, plain.id, { options: [{ label: 'a', color: 'red' }] }, key()))).toEqual(validation(['options'], 'options_not_allowed'));
    expect(await domainErrorOf(core.createField(fx.ctx, { name: 'Priority2', type: 'dropdown', options: [], listIds: [] }, key()))).toEqual(validation(['options'], 'options_required'));
    expect(await domainErrorOf(core.createField(fx.ctx, { name: 'Numero', type: 'number', options: [{ label: 'a', color: 'red' }], listIds: [] }, key()))).toEqual(validation(['options'], 'options_not_allowed'));
    expect(await domainErrorOf(core.createField(fx.ctx, { name: 'Another', type: 'dropdown', options: [{ id: missing, label: 'a', color: 'red' }], listIds: [] }, key()))).toEqual(validation(['options', 0, 'id'], 'unknown_option'));
    expect(await domainErrorOf(core.updateField(fx.ctx, select.id, { options: [{ id: select.options[0]?.id, label: 'a', color: 'red' }, { id: select.options[0]?.id, label: 'b', color: 'red' }] }, key()))).toEqual(validation(['options', 1, 'id'], 'duplicate_option'));
    expect(await core.listFields(fx.ctx)).toEqual({ items: [{ ...select, taskCount: 0 }, { ...plain, taskCount: 0 }] });
  });

  it('[core:field-crud] only the repeated-name error of the index is translated; another database error when renaming surfaces as a persistence failure, without the name', async () => {
    const created = (await core.createField(fx.ctx, text('Client'), key())).response;

    const error = await rejectionOf(core.updateField(fx.ctx, created.id, { name: 'failure confidential' }, 'will-fail'));

    expect(error).toBeInstanceOf(PersistenceError);
    expect(error).toMatchObject({ code: 'P0001' });
    expect(JSON.stringify(error)).not.toContain('confidential');
    expect(await fieldNames()).toEqual([{ name: 'Client' }]);
    expect((await core.updateField(fx.ctx, created.id, { name: 'Contact' }, 'will-fail')).response.name).toBe('Contact');
  });

  it('[core:field-crud] isNameTakenViolation, with the field\'s index, recognizes only its violation, also when wrapped in another error', () => {
    const violation = (constraint: string, code = '23505') => Object.assign(new DatabaseError('x', 1, 'error'), { code, constraint });

    expect(isNameTakenViolation(violation('field_defs_name_unique_idx'), 'field_defs_name_unique_idx')).toBe(true);
    expect(isNameTakenViolation(new Error('wrapping', { cause: violation('field_defs_name_unique_idx') }), 'field_defs_name_unique_idx')).toBe(true);
    expect(isNameTakenViolation(violation('tags_name_unique_idx'), 'field_defs_name_unique_idx')).toBe(false);
    expect(isNameTakenViolation(violation('field_defs_name_unique_idx'))).toBe(false);
  });
});

describe('[core:duplicate-field-name] the name is unique per workspace, ignoring case and telling accents apart', () => {
  it('[core:duplicate-field-name] another case is refused and another accent gets in, and the refused one leaves no activity and no key', async () => {
    await core.createField(fx.ctx, text('Café'), key());
    const activityBefore = await fieldActivity();

    expect(await domainErrorOf(core.createField(fx.ctx, text('CAFÉ'), 'k-repeated'))).toEqual(NAME_TAKEN);
    expect(await domainErrorOf(core.createField(fx.ctx, text(' café '), 'k-repeated'))).toEqual(NAME_TAKEN);
    const accent = await core.createField(fx.ctx, text('Cafe'), key());

    expect(accent.replayed).toBe(false);
    expect(await fieldNames()).toEqual([{ name: 'Café' }, { name: 'Cafe' }]);
    expect((await fieldActivity()).length).toBe(activityBefore.length + 1);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-repeated')).toEqual([]);
  });

  it('[core:duplicate-field-name] the same name in another workspace gets in', async () => {
    const other = await createCoreFixture(testDb.db, 'Other workspace of the fields');
    await core.createField(fx.ctx, text('Client'), key());

    const there = await core.createField(other.ctx, text('Client'), key());

    expect(there.replayed).toBe(false);
    expect(await fieldNames(other.workspaceId)).toEqual([{ name: 'Client' }]);
  });

  it('[core:duplicate-field-name] renaming to another field\'s name is refused (in any case) and nothing changes; swapping only the case of one\'s own name is allowed', async () => {
    const first = (await core.createField(fx.ctx, text('Client'), key())).response;
    const second = (await core.createField(fx.ctx, text('Contact'), key())).response;

    expect(await domainErrorOf(core.updateField(fx.ctx, second.id, { name: 'client' }, key()))).toEqual(NAME_TAKEN);
    expect(await domainErrorOf(core.updateField(fx.ctx, first.id, { name: 'CONTACT' }, key()))).toEqual(NAME_TAKEN);
    const recased = await core.updateField(fx.ctx, first.id, { name: 'CLIENT' }, key());

    expect(recased.response.name).toBe('CLIENT');
    expect(await fieldNames()).toEqual([{ name: 'CLIENT' }, { name: 'Contact' }]);
  });

  it('[core:duplicate-field-name] the database\'s unique index is the arbiter: inserting the same name in another case directly is refused', async () => {
    await core.createField(fx.ctx, text('Client'), key());

    const error = await rejectionOf(testDb.db.insert(fieldDefs).values({ workspaceId: fx.workspaceId, name: 'CLIENT', type: 'text' }));

    expect(isNameTakenViolation(error, 'field_defs_name_unique_idx')).toBe(true);
  });
});

describe('[core:concurrent-duplicate-field-name] two requests with the same name at the same time', () => {
  it('[core:concurrent-duplicate-field-name] the request that waits for the winner\'s transaction ends in name_taken, with no database error and no key left held', async () => {
    const held = await holdLock(testDb.db, (tx) => tx.insert(fieldDefs).values({ workspaceId: fx.workspaceId, name: 'Race', type: 'text' }));
    const loser = domainErrorOf(core.createField(fx.ctx, text('race'), 'loser'));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) === 1, { timeoutMs: 10_000, description: 'the second request waits for the name index' });
    await held.release();

    expect(await loser).toEqual(NAME_TAKEN);
    expect(await fieldNames()).toEqual([{ name: 'Race' }]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'loser')).toEqual([]);
    expect((await core.createField(fx.ctx, text('Other'), 'loser')).replayed).toBe(false);
  });

  it('[core:concurrent-duplicate-field-name] two simultaneous createField calls: one wins and the other gets name_taken; two renames to the same name too', async () => {
    const outcomes = await Promise.allSettled([core.createField(fx.ctx, text('naïve'), key()), core.createField(fx.ctx, text('NAÏVE'), key())]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const refused = outcomes.filter((outcome) => outcome.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason instanceof DomainFailure ? refused[0].reason.error : refused[0]?.reason).toEqual(NAME_TAKEN);

    const a = (await core.createField(fx.ctx, text('a'), key())).response;
    const b = (await core.createField(fx.ctx, text('b'), key())).response;
    const renames = await Promise.allSettled([core.updateField(fx.ctx, a.id, { name: 'target' }, key()), core.updateField(fx.ctx, b.id, { name: 'TARGET' }, key())]);
    expect(renames.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const lost = renames.find((outcome) => outcome.status === 'rejected');
    expect(lost?.reason instanceof DomainFailure ? lost.reason.error : lost?.reason).toEqual(NAME_TAKEN);
    expect((await fieldNames()).filter((row) => row.name.toLowerCase() === 'target')).toHaveLength(1);
  });
});

describe('[core:native-field-name-refused] a native task field\'s name does not get in', () => {
  it('[core:native-field-name-refused] creating with a native name (another case, without accents, with spaces) gives native_field_name, writing nothing and not holding the key', async () => {
    for (const name of ['Descrição', 'DESCRICAO', ' estimativa ', 'Inicio', 'Tipo de Tarefa']) {
      expect(await domainErrorOf(core.createField(fx.ctx, text(name), 'k-native')), name).toEqual(validation(['name'], 'native_field_name'));
    }

    expect(await fieldNames()).toEqual([]);
    expect(await fieldActivity()).toEqual([]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-native')).toEqual([]);
    expect((await core.createField(fx.ctx, text('Estimativa de esforço'), 'k-native')).response.name).toBe('Estimativa de esforço');
  });

  it('[core:native-field-name-refused] renaming to a native name is also refused and the field stays as it was', async () => {
    const created = (await core.createField(fx.ctx, text('Client'), key())).response;

    expect(await domainErrorOf(core.updateField(fx.ctx, created.id, { name: 'ESTIMATE' }, 'k-native'))).toEqual(validation(['name'], 'native_field_name'));
    expect(await domainErrorOf(core.updateField(fx.ctx, created.id, { name: 'assignee' }, 'k-native'))).toEqual(validation(['name'], 'native_field_name'));

    expect(await fieldNames()).toEqual([{ name: 'Client' }]);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-native')).toEqual([]);
    expect((await core.updateField(fx.ctx, created.id, { name: 'Estimate of effort' }, 'k-native')).response.name).toBe('Estimate of effort');
  });
});

describe('[core:removed-option-clears-value] removing an option from the set deletes its values', () => {
  it('[core:removed-option-clears-value] only the removed option\'s value goes; the others\' stay, and renaming or recoloring an option keeps the id and the value', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['High', 'Medium', 'Low'], [fx.listId]), key())).response;
    const [high, medium, low] = created.options;
    if (high === undefined || medium === undefined || low === undefined) throw new Error('options missing');
    const other = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;
    const a = await task('A');
    const b = await task('B');
    const c = await task('C');
    for (const [item, option] of [[a, high], [b, medium], [c, low]] as const) {
      await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: item.id, fieldId: created.id, fieldType: 'dropdown', optionId: option.id });
    }
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: b.id, fieldId: other.id, fieldType: 'text', valueText: 'Acme' });

    const renamed = await core.updateField(fx.ctx, created.id, { options: [{ id: high.id, label: 'Very high', color: 'red' }, { id: medium.id, label: 'Medium', color: 'blue' }, { id: low.id, label: 'Low', color: 'blue' }] }, key());
    expect(renamed.response.options.map((option) => option.id)).toEqual([high.id, medium.id, low.id]);
    expect((await valueRows(created.id)).map((row) => row.optionId).sort()).toEqual([high.id, medium.id, low.id].sort());

    const removed = await core.updateField(fx.ctx, created.id, { options: [{ id: high.id, label: 'Very high', color: 'red' }, { id: low.id, label: 'Low', color: 'blue' }] }, key());

    expect(removed.response.options.map((option) => option.id)).toEqual([high.id, low.id]);
    expect((await valueRows(created.id)).map((row) => [row.itemId, row.optionId])).toEqual(
      [[a.id, high.id], [c.id, low.id]].sort((left, right) => (left[0] ?? '').localeCompare(right[0] ?? '')),
    );
    expect(await valueRows(other.id)).toMatchObject([{ itemId: b.id, valueText: 'Acme' }]);
    const taskActivity = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.itemId), eq(activity.operation, 'update_field')));
    expect(taskActivity).toEqual([]);
  });
});

describe('[core:field-options-order] the received order counts', () => {
  const positions = async (fieldId: string) =>
    (await testDb.pool.query<{ id: string; position: string; xmin: string }>(`SELECT id, position, xmin::text FROM field_options WHERE field_id = $1 ORDER BY position COLLATE "C", id`, [fieldId])).rows;

  it('[core:field-options-order] reordering stores the requested order and reading returns it; the new option enters at the received position', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['x', 'y', 'z']), key())).response;
    const [x, y, z] = created.options;
    if (x === undefined || y === undefined || z === undefined) throw new Error('options missing');
    expect((await positions(created.id)).map((row) => row.position)).toEqual(['0000', '0001', '0002']);

    const reordered = await core.updateField(fx.ctx, created.id, { options: [z, x, y].map((option) => ({ id: option.id, label: option.label, color: option.color })) }, key());
    expect(reordered.response.options.map((option) => option.id)).toEqual([z.id, x.id, y.id]);
    expect((await positions(created.id)).map((row) => [row.id, row.position])).toEqual([[z.id, '0000'], [x.id, '0001'], [y.id, '0002']]);

    const inserted = await core.updateField(
      fx.ctx,
      created.id,
      { options: [{ id: z.id, label: 'z', color: 'blue' }, { label: 'new', color: 'pink' }, { id: x.id, label: 'x', color: 'blue' }, { id: y.id, label: 'y', color: 'blue' }] },
      key(),
    );
    expect(inserted.response.options.map((option) => option.label)).toEqual(['z', 'new', 'x', 'y']);
    expect((await core.listFields(fx.ctx)).items[0]?.options.map((option) => option.label)).toEqual(['z', 'new', 'x', 'y']);
    expect((await positions(created.id)).map((row) => row.position)).toEqual(['0000', '0001', '0002', '0003']);
  });

  it('[core:field-options-order] only the options whose label, color or index changed are rewritten; the other rows stay as they were', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['a', 'b', 'c']), key())).response;
    const asInput = (option: { id: string; label: string; color: 'blue' }) => ({ id: option.id, label: option.label, color: option.color });
    const [a, b, c] = created.options.map((option) => asInput({ ...option, color: 'blue' }));
    if (a === undefined || b === undefined || c === undefined) throw new Error('options missing');
    const before = await positions(created.id);

    await core.updateField(fx.ctx, created.id, { options: [a, b, c, { label: 'd', color: 'blue' }] }, key());
    const afterAdd = await positions(created.id);
    await core.updateField(fx.ctx, created.id, { options: [a, { ...b, label: 'B' }, c, { id: afterAdd[3]?.id, label: 'd', color: 'blue' }] }, key());
    const afterRename = await positions(created.id);

    expect(afterAdd.slice(0, 3)).toEqual(before);
    expect(afterRename[0]).toEqual(before[0]);
    expect(afterRename[1]?.xmin).not.toBe(before[1]?.xmin);
    expect(afterRename[2]).toEqual(before[2]);
    expect(afterRename[3]).toEqual(afterAdd[3]);
  });

  it('[core:field-options-order] the positions of options created by another route (the factory writes a0, a1) are normalized to the index', async () => {
    const raw = await insertField(testDb.db, { workspaceId: fx.workspaceId, name: 'Raw', type: 'dropdown', options: [{ label: 'p' }, { label: 'q' }] });
    const [p, q] = raw.options;
    if (p === undefined || q === undefined) throw new Error('options missing');

    await core.updateField(fx.ctx, raw.field.id, { options: [{ id: p.id, label: 'p', color: p.color }, { id: q.id, label: 'q', color: q.color }] }, key());

    expect((await positions(raw.field.id)).map((row) => row.position)).toEqual(['0000', '0001']);
  });
});

describe('[core:field-activation-per-list] the field is activated per list, and deactivating keeps the values', () => {
  it('[core:field-activation-per-list] swapping the lists changes where the field is active; deactivating keeps the raw values and reactivating brings them back', async () => {
    const created = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;
    const item = await task('With value');
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: item.id, fieldId: created.id, fieldType: 'text', valueText: 'Acme' });

    const moved = await core.updateField(fx.ctx, created.id, { listIds: [secondListId] }, key());
    expect(moved.response.listIds).toEqual([secondListId]);
    expect((await testDb.db.select({ listId: fieldLists.listId }).from(fieldLists).where(eq(fieldLists.fieldId, created.id)))).toEqual([{ listId: secondListId }]);
    expect(await valueRows(created.id)).toMatchObject([{ itemId: item.id, valueText: 'Acme' }]);

    const none = await core.updateField(fx.ctx, created.id, { listIds: [] }, key());
    expect(none.response.listIds).toEqual([]);
    expect(await valueRows(created.id)).toMatchObject([{ valueText: 'Acme' }]);
    expect((await core.listFields(fx.ctx)).items[0]?.taskCount).toBe(1);

    const again = await core.updateField(fx.ctx, created.id, { listIds: [fx.listId, fx.listId] }, key());
    expect(again.response.listIds).toEqual([fx.listId]);
    expect(await valueRows(created.id)).toMatchObject([{ valueText: 'Acme' }]);
  });

  it('[core:field-activation-per-list] a nonexistent list or one from another workspace is unknown_list on listIds[i], writing nothing; an archived list is accepted', async () => {
    const created = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;
    const other = await createCoreFixture(testDb.db, 'Another workspace');
    const activityBefore = await fieldActivity();

    expect(await domainErrorOf(core.updateField(fx.ctx, created.id, { name: 'New name', listIds: [secondListId, '019a0000-0000-7000-8000-00000000dead'] }, 'k-list'))).toEqual(validation(['listIds', 1], 'unknown_list'));
    expect(await domainErrorOf(core.updateField(fx.ctx, created.id, { listIds: [other.listId] }, 'k-list'))).toEqual(validation(['listIds', 0], 'unknown_list'));
    expect(await domainErrorOf(core.createField(fx.ctx, text('Another', [other.listId]), 'k-list'))).toEqual(validation(['listIds', 0], 'unknown_list'));

    expect(await core.listFields(fx.ctx)).toEqual({ items: [{ ...created, taskCount: 0 }] });
    expect(await fieldActivity()).toEqual(activityBefore);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-list')).toEqual([]);

    await testDb.db.update(lists).set({ archivedAt: sql`now()` }).where(eq(lists.id, secondListId));
    expect((await core.updateField(fx.ctx, created.id, { listIds: [secondListId] }, 'k-list')).response.listIds).toEqual([secondListId]);
  });
});

describe('[core:field-delete] deleting the field', () => {
  it('[core:field-delete] it disappears with its options, its activations and the raw values, with no activity on the tasks and with one delete_field on the workspace', async () => {
    const created = (await core.createField(fx.ctx, dropdown('Urgency', ['High', 'Low'], [fx.listId, secondListId]), key())).response;
    const survivor = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;
    const [high] = created.options;
    const live = await task('Alive');
    const archived = await task('Archived one');
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: live.id, fieldId: created.id, fieldType: 'dropdown', optionId: high?.id });
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: archived.id, fieldId: created.id, fieldType: 'dropdown', optionId: high?.id });
    await setFieldValue(testDb.db, { workspaceId: fx.workspaceId, itemId: live.id, fieldId: survivor.id, fieldType: 'text', valueText: 'Acme' });
    await archiveTask(testDb.db, archived.id);
    const taskActivityBefore = await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.itemId)));

    const deleted = await core.deleteField(fx.ctx, created.id, key());

    expect(deleted).toEqual({ response: { id: created.id }, replayed: false });
    expect(await testDb.db.select({ id: fieldDefs.id }).from(fieldDefs).where(eq(fieldDefs.id, created.id))).toEqual([]);
    expect(await testDb.db.select({ id: fieldOptions.id }).from(fieldOptions).where(eq(fieldOptions.fieldId, created.id))).toEqual([]);
    expect(await testDb.db.select({ id: fieldLists.listId }).from(fieldLists).where(eq(fieldLists.fieldId, created.id))).toEqual([]);
    expect(await valueRows(created.id)).toEqual([]);
    expect(await valueRows(survivor.id)).toMatchObject([{ valueText: 'Acme' }]);
    expect(await testDb.db.select({ id: activity.id }).from(activity).where(and(eq(activity.workspaceId, fx.workspaceId), isNotNull(activity.itemId)))).toEqual(taskActivityBefore);
    const last = (await fieldActivity()).at(-1);
    expect(last).toMatchObject({ operation: 'delete_field', itemId: null, revision: null, after: null, before: created });
    expect((await core.listFields(fx.ctx)).items.map((field) => field.id)).toEqual([survivor.id]);
    expect(await domainErrorOf(core.deleteField(fx.ctx, created.id, key()))).toEqual({ kind: 'not_found', resource: 'field' });
    expect(await domainErrorOf(core.deleteField(fx.ctx, 'x', key()))).toEqual(validation(['fieldId'], 'invalid_format'));
  });
});

describe('[core:idempotent-field-write] the same key returns the stored response', () => {
  it('[core:idempotent-field-write] repeating create, edit and delete with the same key returns the stored response, with no new activity', async () => {
    const created = await core.createField(fx.ctx, text('Client', [fx.listId]), 'k-create');
    const doomed = (await core.createField(fx.ctx, text('Ephemeral'), key())).response;
    const updated = await core.updateField(fx.ctx, created.response.id, { name: 'Contact' }, 'k-edit');
    const deleted = await core.deleteField(fx.ctx, doomed.id, 'k-remove');
    const total = async () => (await testDb.db.select().from(activity).where(eq(activity.workspaceId, fx.workspaceId))).length;
    const before = await total();

    const again = [
      await core.createField(fx.ctx, text('Client', [fx.listId]), 'k-create'),
      await core.updateField(fx.ctx, created.response.id, { name: 'Contact' }, 'k-edit'),
      await core.deleteField(fx.ctx, doomed.id, 'k-remove'),
    ];

    expect(again.map((outcome) => outcome.replayed)).toEqual([true, true, true]);
    expect(again.map((outcome) => outcome.response)).toEqual([created.response, updated.response, deleted.response]);
    expect(await total()).toBe(before);
  });

  it('[core:idempotent-field-write] the same key with another request is conflict idempotency, in the three writes', async () => {
    const created = (await core.createField(fx.ctx, text('Client'), 'k-create')).response;
    await core.updateField(fx.ctx, created.id, { name: 'Contact' }, 'k-edit');
    const other = (await core.createField(fx.ctx, text('Another'), key())).response;
    await core.deleteField(fx.ctx, other.id, 'k-remove');
    const conflict = { kind: 'conflict', reason: 'idempotency' };

    expect(await domainErrorOf(core.createField(fx.ctx, text('Different'), 'k-create'))).toEqual(conflict);
    expect(await domainErrorOf(core.updateField(fx.ctx, created.id, { name: 'Different' }, 'k-edit'))).toEqual(conflict);
    expect(await domainErrorOf(core.deleteField(fx.ctx, created.id, 'k-remove'))).toEqual(conflict);
  });
});

describe('[core:field-person-only] agent reads, but does not write fields', () => {
  it('[core:field-person-only] the agent is forbidden in the three writes, before reserving the key, without charging the quota or writing', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const created = (await core.createField(fx.ctx, text('Client'), key())).response;
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const activityBefore = await fieldActivity();
    const forbidden = { kind: 'forbidden' };

    expect(await domainErrorOf(core.createField(grant.ctx, text('Of the agent'), 'agent-1'))).toEqual(forbidden);
    expect(await domainErrorOf(core.updateField(grant.ctx, created.id, { name: 'Of the agent' }, 'agent-2'))).toEqual(forbidden);
    expect(await domainErrorOf(core.deleteField(grant.ctx, created.id, 'agent-3'))).toEqual(forbidden);

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect(await fieldActivity()).toEqual(activityBefore);
    expect(await fieldNames()).toEqual([{ name: 'Client' }]);
    expect((await core.listFields(grant.ctx)).items).toEqual([{ ...created, taskCount: 0 }]);
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.listFields({ workspaceId: fx.workspaceId, actorId: stranger.actorId }))).toEqual(forbidden);
  });
});

describe('[core:field-other-workspace] another workspace\'s field does not exist here', () => {
  it('[core:field-other-workspace] editing and deleting give not_found, the list does not show it and it stays there', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the fields');
    const foreign = (await core.createField(other.ctx, dropdown('Of the other one', ['High']), key())).response;
    await core.createField(fx.ctx, text('Mine'), key());

    expect(await domainErrorOf(core.updateField(fx.ctx, foreign.id, { name: 'Invaded' }, key()))).toEqual({ kind: 'not_found', resource: 'field' });
    expect(await domainErrorOf(core.deleteField(fx.ctx, foreign.id, key()))).toEqual({ kind: 'not_found', resource: 'field' });

    expect((await core.listFields(fx.ctx)).items.map((field) => field.name)).toEqual(['Mine']);
    expect(await core.listFields(other.ctx)).toEqual({ items: [{ ...foreign, taskCount: 0 }] });
  });

  it('[core:field-other-workspace] another field\'s option (from the same workspace or another) is unknown_option, writing nothing', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the fields');
    const mine = (await core.createField(fx.ctx, dropdown('Urgency', ['High']), key())).response;
    const sibling = (await core.createField(fx.ctx, dropdown('Stage', ['Beginning']), key())).response;
    const foreign = (await core.createField(other.ctx, dropdown('Of the other one', ['High']), key())).response;
    const activityBefore = await fieldActivity();

    for (const option of [sibling.options[0], foreign.options[0]]) {
      expect(await domainErrorOf(core.updateField(fx.ctx, mine.id, { options: [{ id: option?.id, label: 'Stolen', color: 'red' }] }, 'k-option'))).toEqual(validation(['options', 0, 'id'], 'unknown_option'));
    }

    expect(await core.listFields(fx.ctx)).toEqual({ items: [{ ...mine, taskCount: 0 }, { ...sibling, taskCount: 0 }] });
    expect(await fieldActivity()).toEqual(activityBefore);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'k-option')).toEqual([]);
  });
});

describe('[core:concurrent-field-update] two edits of the same field at the same time', () => {
  it('[core:concurrent-field-update] they end with the whole state of one of them, never mixed and never with a database error', async () => {
    for (let round = 0; round < 4; round += 1) {
      const created = (await core.createField(fx.ctx, dropdown(`Urgency ${String(round)}`, ['a', 'b'], [fx.listId]), key())).response;
      const [a, b] = created.options;
      if (a === undefined || b === undefined) throw new Error('options missing');
      const first = core.updateField(
        fx.ctx,
        created.id,
        { name: `Alfa ${String(round)}`, options: [{ id: b.id, label: 'B1', color: 'red' }, { id: a.id, label: 'A1', color: 'red' }], listIds: [fx.listId] },
        key(),
      );
      const second = core.updateField(
        fx.ctx,
        created.id,
        { name: `Beta ${String(round)}`, options: [{ id: a.id, label: 'A2', color: 'green' }, { id: b.id, label: 'B2', color: 'green' }, { label: 'new', color: 'pink' }], listIds: [secondListId] },
        key(),
      );

      const outcomes = await Promise.all([first, second]);

      const read = (await core.listFields(fx.ctx)).items.find((field) => field.id === created.id);
      expect([outcomes[0].response, outcomes[1].response]).toContainEqual(FieldDef.parse(read));
      const labels = read?.options.map((option) => option.label);
      expect([['B1', 'A1'], ['A2', 'B2', 'new']]).toContainEqual(labels);
      expect(read?.listIds).toEqual(labels?.[0] === 'B1' ? [fx.listId] : [secondListId]);
      expect(read?.name).toBe(labels?.[0] === 'B1' ? `Alfa ${String(round)}` : `Beta ${String(round)}`);
    }
  });

  it('[core:concurrent-field-update] editing and deleting at the same time: the field disappears, and whoever edited later gets not_found instead of a database error', async () => {
    const created = (await core.createField(fx.ctx, text('Client', [fx.listId]), key())).response;

    const outcomes = await Promise.allSettled([core.updateField(fx.ctx, created.id, { name: 'New', listIds: [secondListId] }, key()), core.deleteField(fx.ctx, created.id, key())]);

    expect(outcomes[1].status).toBe('fulfilled');
    if (outcomes[0].status === 'rejected') expect(outcomes[0].reason instanceof DomainFailure ? outcomes[0].reason.error : outcomes[0].reason).toEqual({ kind: 'not_found', resource: 'field' });
    expect(await fieldNames()).toEqual([]);
    expect(await testDb.db.select({ id: fieldLists.listId }).from(fieldLists).where(eq(fieldLists.fieldId, created.id))).toEqual([]);
  });
});
