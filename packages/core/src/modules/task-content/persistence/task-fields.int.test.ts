import type { CreateFieldInput, FieldDef } from '@physalis/contracts';
import { activity, fieldOptions, fieldValues, items } from '@physalis/db';
import {
  activityOf,
  createCoreFixture,
  createList,
  createTaskViaCore,
  grantAgentSession,
  holdLock,
  idempotencyEntries,
  openTestDb,
  sessionUsage,
  taskState,
  waitFor,
  waitingSessions,
  workspaceSnapshot,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseContext } from '../../../shared/domain/index.ts';
import type { ApiCore } from '../../../api-core.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { createCore } from '../../../create-core.ts';
import { applyTaskFields } from './task-fields.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

let testDb: TestDb;
let core: ApiCore;
let fx: CoreFixture;
let secondListId: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace of the field values');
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

const key = () => randomUUID();
const validation = (...issues: { path: (string | number)[]; code: string }[]) => ({ kind: 'validation', issues });
const issue = (index: number, part: 'fieldId' | 'value', code: string) => ({ path: ['changes', index, part], code });

async function task(title = 'Task', overrides: Record<string, unknown> = {}) {
  return createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title, ...overrides });
}

async function field(name: string, type: CreateFieldInput['type'], options: string[] = [], listIds: string[] = [fx.listId], ctx = fx.ctx): Promise<FieldDef> {
  const input = { name, type, options: options.map((label) => ({ label, color: 'blue' as const })), listIds };
  return (await core.createField(ctx, input, key())).response;
}

const set = (taskId: string, changes: { fieldId: string; value: string | number | null }[], idempotencyKey: string = key(), ctx = fx.ctx) =>
  core.setTaskFields(ctx, taskId, { changes }, idempotencyKey);

const fieldsOf = async (taskId: string, ctx = fx.ctx) => (await core.listTaskFields(ctx, taskId)).fields;

async function valueActivity(taskId: string) {
  return (await activityOf(testDb.db, fx.workspaceId, taskId)).filter((entry) => entry.operation === 'set_field_value');
}

const storedRows = (taskId: string) =>
  testDb.db
    .select({ fieldId: fieldValues.fieldId, text: fieldValues.valueText, number: fieldValues.valueNumber, date: fieldValues.valueDate, optionId: fieldValues.optionId })
    .from(fieldValues)
    .where(and(eq(fieldValues.workspaceId, fx.workspaceId), eq(fieldValues.itemId, taskId)))
    .orderBy(asc(fieldValues.fieldId));

describe('[core:field-value-crud] writing, reading, changing and clearing', () => {
  it('[core:field-value-crud] writes text, number, date and dropdown, reads by id and by ref, and the task\'s revision does not change', async () => {
    const target = await task();
    const [client, effort, due, level] = [
      await field('Client', 'text'),
      await field('Effort', 'number'),
      await field('Delivery', 'date'),
      await field('Level', 'dropdown', ['Lowest', 'Highest']),
    ];
    const high = level.options[1];
    if (high === undefined) throw new Error('options missing');
    const before = await taskState(testDb.db, fx.workspaceId, target.id);

    const result = await set(
      target.id,
      [
        { fieldId: client.id, value: '  Acme  ' },
        { fieldId: effort.id, value: 12.5 },
        { fieldId: due.id, value: '2026-11-16' },
        { fieldId: level.id, value: high.id },
      ],
      'save-everything',
    );

    const expected = { [client.id]: 'Acme', [effort.id]: 12.5, [due.id]: '2026-11-16', [level.id]: high.id };
    expect(result).toEqual({ response: { taskId: target.id, fields: expected }, replayed: false });
    expect(await fieldsOf(target.id)).toEqual(expected);
    expect((await core.listTaskFields(fx.ctx, target.ref)).fields).toEqual(expected);
    expect((await core.listTaskFields(fx.ctx, target.ref)).taskId).toBe(target.id);
    const rows = await storedRows(target.id);
    expect(rows).toHaveLength(4);
    expect(rows.find((row) => row.fieldId === effort.id)).toMatchObject({ number: '12.5', text: null, date: null, optionId: null });
    expect(rows.find((row) => row.fieldId === level.id)).toMatchObject({ optionId: high.id, text: null, number: null, date: null });
    expect(await taskState(testDb.db, fx.workspaceId, target.id)).toEqual(before);
    expect((await core.getTask(fx.ctx, target.id)).revision).toBe(target.revision);
  });

  it('[core:field-value-crud] one activity per field that changed, with null revision, the before and after (in the dropdown, the label) and the detail in the history', async () => {
    const target = await task();
    const [client, effort, level] = [await field('Client', 'text'), await field('Effort', 'number'), await field('Level', 'dropdown', ['Lowest', 'Highest'])];
    const [low, high] = level.options;
    if (low === undefined || high === undefined) throw new Error('options missing');

    await set(target.id, [
      { fieldId: client.id, value: 'Acme' },
      { fieldId: level.id, value: low.id },
    ]);
    await set(target.id, [
      { fieldId: effort.id, value: 8 },
      { fieldId: level.id, value: high.id },
    ]);
    await set(target.id, [{ fieldId: client.id, value: null }]);

    const entries = await valueActivity(target.id);
    const payload = (def: FieldDef, value: string | number | null) => ({ fieldId: def.id, name: def.name, type: def.type, value });
    const option = (value: string | null, optionId: string | null) => ({ ...payload(level, value), optionId });
    expect(entries.map((entry) => [entry.before, entry.after])).toEqual([
      [payload(client, null), payload(client, 'Acme')],
      [option(null, null), option('Lowest', low.id)],
      [payload(effort, null), payload(effort, 8)],
      [option('Lowest', low.id), option('Highest', high.id)],
      [payload(client, 'Acme'), payload(client, null)],
    ]);
    for (const entry of entries) expect(entry).toMatchObject({ operation: 'set_field_value', revision: null, actorId: fx.actorId });
    const history = (await core.listTaskActivity(fx.ctx, target.id, {})).items.filter((item) => item.operation === 'set_field_value');
    expect(history.map((item) => item.detail)).toEqual([
      { kind: 'field', fieldId: client.id, name: 'Client', type: 'text', from: null, to: 'Acme' },
      { kind: 'field', fieldId: level.id, name: 'Level', type: 'dropdown', from: null, to: 'Lowest' },
      { kind: 'field', fieldId: effort.id, name: 'Effort', type: 'number', from: null, to: 8 },
      { kind: 'field', fieldId: level.id, name: 'Level', type: 'dropdown', from: 'Lowest', to: 'Highest' },
      { kind: 'field', fieldId: client.id, name: 'Client', type: 'text', from: 'Acme', to: null },
    ]);
    for (const item of history) expect(item).toMatchObject({ revision: null, changes: [] });
  });

  it('[core:field-value-crud] changing the value rewrites the row, and clearing with null and with empty text deletes the rows', async () => {
    const target = await task();
    const [client, effort, due] = [await field('Client', 'text'), await field('Effort', 'number'), await field('Delivery', 'date')];
    await set(target.id, [
      { fieldId: client.id, value: 'Acme' },
      { fieldId: effort.id, value: 1 },
      { fieldId: due.id, value: '2026-11-16' },
    ]);

    await set(target.id, [
      { fieldId: client.id, value: 'Globex' },
      { fieldId: effort.id, value: -0.5 },
      { fieldId: due.id, value: '2027-01-31' },
    ]);
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'Globex', [effort.id]: -0.5, [due.id]: '2027-01-31' });
    expect(await storedRows(target.id)).toHaveLength(3);

    await set(target.id, [{ fieldId: client.id, value: '   ' }, { fieldId: effort.id, value: null }]);
    expect(await fieldsOf(target.id)).toEqual({ [due.id]: '2027-01-31' });
    expect(await storedRows(target.id)).toHaveLength(1);
    const last = await set(target.id, [{ fieldId: due.id, value: null }]);
    expect(last.response).toEqual({ taskId: target.id, fields: {} });
    const cleared = (await valueActivity(target.id)).slice(-3, -1);
    expect(cleared.map((entry) => entry.after)).toEqual([
      { fieldId: client.id, name: 'Client', type: 'text', value: null },
      { fieldId: effort.id, name: 'Effort', type: 'number', value: null },
    ]);
  });

  it('[core:field-value-crud] a value equal to the one already there and clearing what is already empty write no activity, but store the key\'s response', async () => {
    const target = await task();
    const [client, effort] = [await field('Client', 'text'), await field('Effort', 'number')];
    await set(target.id, [
      { fieldId: client.id, value: 'Acme' },
      { fieldId: effort.id, value: 0.1 },
    ]);
    const entries = (await valueActivity(target.id)).length;
    const keysBefore = (await idempotencyEntries(testDb.db, fx.workspaceId)).length;

    const same = await set(target.id, [
      { fieldId: client.id, value: ' Acme ' },
      { fieldId: effort.id, value: 0.1 },
    ], 'same');
    const empty = await set(target.id, [{ fieldId: (await field('Another', 'text')).id, value: null }], 'empty');

    expect(same.response.fields).toEqual({ [client.id]: 'Acme', [effort.id]: 0.1 });
    expect(empty.replayed).toBe(false);
    expect((await valueActivity(target.id)).length).toBe(entries);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).length).toBe(keysBefore + 3);
  });

  it('[core:field-value-crud] the request accepts the same field only once, the change list cannot be empty, and the activity stores the context\'s trace_id', async () => {
    const target = await task();
    const client = await field('Client', 'text');
    expect(await domainErrorOf(set(target.id, []))).toEqual(validation({ path: ['changes'], code: 'empty_changes' }));
    expect(
      await domainErrorOf(
        set(target.id, [
          { fieldId: client.id, value: 'a' },
          { fieldId: client.id, value: 'b' },
        ]),
      ),
    ).toEqual(validation(issue(1, 'fieldId', 'duplicate_field')));
    expect(await domainErrorOf(set('TASK-1', [{ fieldId: client.id, value: 'a' }]))).toEqual(validation({ path: ['taskId'], code: 'invalid_format' }));
    expect(await storedRows(target.id)).toEqual([]);

    await core.setTaskFields({ ...fx.ctx, traceId: '4bf92f3577b34da6a3ce929d0e0e4736' }, target.id, { changes: [{ fieldId: client.id, value: 'a' }] }, key());
    expect((await valueActivity(target.id)).map((entry) => entry.traceId)).toEqual(['4bf92f3577b34da6a3ce929d0e0e4736']);
  });
});

describe('[core:field-value-invalid] invalid values fail the whole request', () => {
  it('[core:field-value-invalid] wrong type, out-of-range number, nonexistent date, 1001-character text, NUL and another field\'s option are 422 at the right index', async () => {
    const target = await task();
    const [client, effort, due, level, other] = [
      await field('Client', 'text'),
      await field('Effort', 'number'),
      await field('Delivery', 'date'),
      await field('Level', 'dropdown', ['Lowest']),
      await field('Another level', 'dropdown', ['Purple']),
    ];
    const foreignOption = other.options[0];
    if (foreignOption === undefined) throw new Error('options missing');
    const cases: { fieldId: string; value: string | number; expected: ReturnType<typeof issue> }[] = [
      { fieldId: client.id, value: 7, expected: issue(0, 'value', 'invalid_value') },
      { fieldId: client.id, value: 'a'.repeat(1001), expected: issue(0, 'value', 'invalid_value') },
      { fieldId: client.id, value: 'a\u0000b', expected: issue(0, 'value', 'invalid_value') },
      { fieldId: effort.id, value: '7', expected: issue(0, 'value', 'invalid_value') },
      { fieldId: effort.id, value: 1e15 + 1, expected: issue(0, 'value', 'invalid_value') },
      { fieldId: effort.id, value: -1e16, expected: issue(0, 'value', 'invalid_value') },
      { fieldId: due.id, value: '2026-02-30', expected: issue(0, 'value', 'invalid_value') },
      { fieldId: due.id, value: '16/11/2026', expected: issue(0, 'value', 'invalid_value') },
      { fieldId: due.id, value: 20261116, expected: issue(0, 'value', 'invalid_value') },
      { fieldId: level.id, value: foreignOption.id, expected: issue(0, 'value', 'unknown_option') },
      { fieldId: level.id, value: randomUUID(), expected: issue(0, 'value', 'unknown_option') },
      { fieldId: level.id, value: 3, expected: issue(0, 'value', 'invalid_value') },
    ];
    for (const { fieldId, value, expected } of cases) {
      expect(await domainErrorOf(set(target.id, [{ fieldId, value }])), `${String(value).slice(0, 12)} in ${fieldId}`).toEqual(validation(expected));
    }
    expect(await storedRows(target.id)).toEqual([]);
    expect(await valueActivity(target.id)).toEqual([]);
  });

  it('[core:field-value-invalid] one invalid value in the middle fails the request without writing the others, points out all the indexes and does not store the key', async () => {
    const target = await task();
    const [client, effort, due] = [await field('Client', 'text'), await field('Effort', 'number'), await field('Delivery', 'date')];
    const missing = randomUUID();
    const inactive = await field('No list', 'text', [], []);
    const before = await workspaceSnapshot(testDb.db, fx.workspaceId);

    const error = await domainErrorOf(
      set(
        target.id,
        [
          { fieldId: client.id, value: 'ok' },
          { fieldId: effort.id, value: 'is not a number' },
          { fieldId: due.id, value: '2026-11-16' },
          { fieldId: missing, value: 'x' },
          { fieldId: inactive.id, value: 'y' },
        ],
        'invalid-in-the-middle',
      ),
    );

    expect(error).toEqual(
      validation(issue(1, 'value', 'invalid_value'), issue(3, 'fieldId', 'unknown_field'), issue(4, 'fieldId', 'field_not_active')),
    );
    expect(await storedRows(target.id)).toEqual([]);
    expect(await valueActivity(target.id)).toEqual([]);
    expect(await workspaceSnapshot(testDb.db, fx.workspaceId)).toEqual(before);
    expect((await idempotencyEntries(testDb.db, fx.workspaceId)).filter((entry) => entry.key === 'invalid-in-the-middle')).toEqual([]);
    expect((await set(target.id, [{ fieldId: client.id, value: 'ok' }], 'invalid-in-the-middle')).replayed).toBe(false);
  });

  it('[core:field-value-invalid] the 1000-character text, the number at the limit and the date 29/02 of a leap year are valid', async () => {
    const target = await task();
    const [client, effort, due] = [await field('Client', 'text'), await field('Effort', 'number'), await field('Delivery', 'date')];

    const result = await set(target.id, [
      { fieldId: client.id, value: 'ç'.repeat(1000) },
      { fieldId: effort.id, value: 1e15 },
      { fieldId: due.id, value: '2028-02-29' },
    ]);

    expect(result.response.fields).toEqual({ [client.id]: 'ç'.repeat(1000), [effort.id]: 1e15, [due.id]: '2028-02-29' });
    expect(await set(target.id, [{ fieldId: effort.id, value: -1e15 }])).toMatchObject({ response: { fields: { [effort.id]: -1e15 } } });
  });
});

describe('[core:inactive-field-refused] only the field active in the task\'s list counts', () => {
  it('[core:inactive-field-refused] writing and clearing a field the list does not activate is field_not_active, writing nothing; activating the field in the list frees it', async () => {
    const target = await task();
    const elsewhere = await field('Only from another list', 'text', [], [secondListId]);
    const orphan = await field('In no list', 'number', [], []);

    expect(await domainErrorOf(set(target.id, [{ fieldId: elsewhere.id, value: 'x' }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await domainErrorOf(set(target.id, [{ fieldId: elsewhere.id, value: null }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await domainErrorOf(set(target.id, [{ fieldId: orphan.id, value: 3 }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await storedRows(target.id)).toEqual([]);
    expect(await valueActivity(target.id)).toEqual([]);

    await core.updateField(fx.ctx, elsewhere.id, { listIds: [secondListId, fx.listId] }, key());
    expect((await set(target.id, [{ fieldId: elsewhere.id, value: 'now valid' }])).response.fields).toEqual({ [elsewhere.id]: 'now valid' });
  });

  it('[core:inactive-field-refused] a subtask counts by its own list: it accepts a value of an active field and refuses it when the list stops activating it', async () => {
    const mother = await task('Parent');
    const child = await task('Child', { parentTaskId: mother.id });
    const client = await field('Client', 'text');

    expect((await set(child.id, [{ fieldId: client.id, value: 'from the child' }])).response.fields).toEqual({ [client.id]: 'from the child' });

    await core.updateField(fx.ctx, client.id, { listIds: [secondListId] }, key());
    expect(await domainErrorOf(set(child.id, [{ fieldId: client.id, value: 'another' }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await fieldsOf(child.id)).toEqual({});
  });
});

describe('[core:field-value-move-list] moving the task neither deletes nor copies a value', () => {
  it('[core:field-value-move-list] without the active field at the destination the value stays stored and hidden, the write is refused, and going back or activating the field brings the value back', async () => {
    const mother = await task('Parent');
    const child = await task('Child', { parentTaskId: mother.id });
    const [client, effort] = [await field('Client', 'text', [], [fx.listId, secondListId]), await field('Effort', 'number')];
    await set(mother.id, [
      { fieldId: client.id, value: 'Acme' },
      { fieldId: effort.id, value: 5 },
    ]);
    await set(child.id, [{ fieldId: effort.id, value: 2 }]);
    const activityBefore = (await valueActivity(mother.id)).length;

    await core.moveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: mother.revision }], toListId: secondListId }, key());

    expect(await fieldsOf(mother.id)).toEqual({ [client.id]: 'Acme' });
    expect(await fieldsOf(child.id)).toEqual({});
    const raw = await storedRows(mother.id);
    expect(raw.map((row) => row.fieldId).sort()).toEqual([client.id, effort.id].sort());
    expect(raw.find((row) => row.fieldId === effort.id)).toMatchObject({ number: '5' });
    expect((await core.listTasks(fx.ctx, { listId: secondListId })).items.find((item) => item.id === mother.id)?.fields).toEqual({ [client.id]: 'Acme' });
    expect(await domainErrorOf(set(mother.id, [{ fieldId: effort.id, value: 9 }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await domainErrorOf(set(mother.id, [{ fieldId: effort.id, value: null }]))).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
    expect(await fieldsOf(mother.id)).toEqual({ [client.id]: 'Acme' });
    expect((await valueActivity(mother.id)).length).toBe(activityBefore);

    await core.updateField(fx.ctx, effort.id, { listIds: [fx.listId, secondListId] }, key());
    expect(await fieldsOf(mother.id)).toEqual({ [client.id]: 'Acme', [effort.id]: 5 });
    expect(await fieldsOf(child.id)).toEqual({ [effort.id]: 2 });
    await core.updateField(fx.ctx, effort.id, { listIds: [fx.listId] }, key());
    expect(await fieldsOf(mother.id)).toEqual({ [client.id]: 'Acme' });

    const moved = await core.getTask(fx.ctx, mother.id);
    await core.moveTasks(fx.ctx, { tasks: [{ taskId: mother.id, expectedRevision: moved.revision }], toListId: fx.listId }, key());
    expect(await fieldsOf(mother.id)).toEqual({ [client.id]: 'Acme', [effort.id]: 5 });
    expect(await fieldsOf(child.id)).toEqual({ [effort.id]: 2 });
    expect((await valueActivity(mother.id)).length).toBe(activityBefore);
  });
});

describe('[core:field-value-removed-option] removed option and deleted field clear the values', () => {
  it('[core:field-value-removed-option] removing the option takes its value out and keeps the others; deleting the field takes all of them out; no activity on the tasks', async () => {
    const [one, two, three] = [await task('One'), await task('Two'), await task('Three')];
    const level = await field('Level', 'dropdown', ['Lowest', 'Medium', 'Highest']);
    const client = await field('Client', 'text');
    const [low, mid, high] = level.options;
    if (low === undefined || mid === undefined || high === undefined) throw new Error('options missing');
    await set(one.id, [{ fieldId: level.id, value: low.id }, { fieldId: client.id, value: 'Acme' }]);
    await set(two.id, [{ fieldId: level.id, value: mid.id }]);
    await set(three.id, [{ fieldId: level.id, value: high.id }]);
    const activityBefore = [one, two, three].map(async (item) => (await activityOf(testDb.db, fx.workspaceId, item.id)).length);

    await core.updateField(fx.ctx, level.id, { options: [low, high].map((option) => ({ id: option.id, label: option.label, color: option.color })) }, key());

    expect(await fieldsOf(one.id)).toEqual({ [level.id]: low.id, [client.id]: 'Acme' });
    expect(await fieldsOf(two.id)).toEqual({});
    expect(await fieldsOf(three.id)).toEqual({ [level.id]: high.id });
    const listed = (await core.listTasks(fx.ctx, { listId: fx.listId })).items;
    expect(listed.find((item) => item.id === two.id)?.fields).toEqual({});
    expect(await testDb.db.select().from(fieldOptions).where(eq(fieldOptions.id, mid.id))).toEqual([]);
    expect(await domainErrorOf(set(two.id, [{ fieldId: level.id, value: mid.id }]))).toEqual(validation(issue(0, 'value', 'unknown_option')));

    await core.deleteField(fx.ctx, level.id, key());

    expect(await fieldsOf(one.id)).toEqual({ [client.id]: 'Acme' });
    expect(await fieldsOf(three.id)).toEqual({});
    expect(await domainErrorOf(set(three.id, [{ fieldId: level.id, value: null }]))).toEqual(validation(issue(0, 'fieldId', 'unknown_field')));
    const activityAfter = [one, two, three].map(async (item) => (await activityOf(testDb.db, fx.workspaceId, item.id)).length);
    expect(await Promise.all(activityAfter)).toEqual(await Promise.all(activityBefore));
  });
});

describe('[core:idempotent-field-value] the idempotency key', () => {
  it('[core:idempotent-field-value] repeating with the same key returns the stored response, with no new activity and no rewrite', async () => {
    const target = await task();
    const client = await field('Client', 'text');
    const first = await set(target.id, [{ fieldId: client.id, value: 'Acme' }], 'same-key');
    await set(target.id, [{ fieldId: client.id, value: 'Globex' }]);
    const entries = (await valueActivity(target.id)).length;

    const again = await set(target.id, [{ fieldId: client.id, value: 'Acme' }], 'same-key');

    expect(again).toEqual({ response: first.response, replayed: true });
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'Globex' });
    expect((await valueActivity(target.id)).length).toBe(entries);
  });

  it('[core:idempotent-field-value] another request with the same key is conflict idempotency, and the same key serves another task only as a conflict', async () => {
    const [one, two] = [await task('One'), await task('Two')];
    const client = await field('Client', 'text');
    await set(one.id, [{ fieldId: client.id, value: 'Acme' }], 'key-unique');

    expect(await domainErrorOf(set(one.id, [{ fieldId: client.id, value: 'Another' }], 'key-unique'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await domainErrorOf(set(two.id, [{ fieldId: client.id, value: 'Acme' }], 'key-unique'))).toEqual({ kind: 'conflict', reason: 'idempotency' });
    expect(await fieldsOf(two.id)).toEqual({});
    expect(await fieldsOf(one.id)).toEqual({ [client.id]: 'Acme' });
  });
});

describe('[core:field-value-person-only] agent reads, but does not write values', () => {
  it('[core:field-value-person-only] the agent is forbidden, before reserving the key, without charging the quota or writing; reading is valid for it', async () => {
    const target = await task();
    const client = await field('Client', 'text');
    await set(target.id, [{ fieldId: client.id, value: 'Acme' }]);
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const usageBefore = await sessionUsage(testDb.db, grant.sessionId);
    const keysBefore = await idempotencyEntries(testDb.db, fx.workspaceId);
    const entries = await valueActivity(target.id);

    expect(await domainErrorOf(set(target.id, [{ fieldId: client.id, value: 'Of the agent' }], 'agent-1', grant.ctx))).toEqual({ kind: 'forbidden' });

    expect(await sessionUsage(testDb.db, grant.sessionId)).toEqual(usageBefore);
    expect(await idempotencyEntries(testDb.db, fx.workspaceId)).toEqual(keysBefore);
    expect(await valueActivity(target.id)).toEqual(entries);
    expect(await fieldsOf(target.id, grant.ctx)).toEqual({ [client.id]: 'Acme' });
    const stranger = await createCoreFixture(testDb.db, 'Another workspace');
    expect(await domainErrorOf(core.listTaskFields({ workspaceId: fx.workspaceId, actorId: stranger.actorId }, target.id))).toEqual({ kind: 'forbidden' });
  });
});

describe('[core:field-value-archived-task] archived task', () => {
  it('[core:field-value-archived-task] the write gives task_archived without writing, the read gives not_found, and the value comes back when the task is restored', async () => {
    const target = await task();
    const client = await field('Client', 'text');
    await set(target.id, [{ fieldId: client.id, value: 'Acme' }]);
    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: target.id, expectedRevision: target.revision }] }, key());

    expect(await domainErrorOf(set(target.id, [{ fieldId: client.id, value: 'New' }]))).toEqual(validation({ path: ['taskId'], code: 'task_archived' }));
    expect(await domainErrorOf(core.listTaskFields(fx.ctx, target.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listTaskFields(fx.ctx, target.ref))).toEqual({ kind: 'not_found', resource: 'task' });
    expect((await storedRows(target.id)).map((row) => row.text)).toEqual(['Acme']);

    await core.restoreTasks(fx.ctx, { taskIds: [target.id] }, key());

    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'Acme' });
    expect((await set(target.id, [{ fieldId: client.id, value: 'New' }])).response.fields).toEqual({ [client.id]: 'New' });
  });

  it('[core:field-value-archived-task] a deleted task is not_found on writing and reading', async () => {
    const target = await task();
    const client = await field('Client', 'text');
    await testDb.db.update(items).set({ deletedAt: sql`now()` }).where(eq(items.id, target.id));

    expect(await domainErrorOf(set(target.id, [{ fieldId: client.id, value: 'x' }]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listTaskFields(fx.ctx, target.id))).toEqual({ kind: 'not_found', resource: 'task' });
  });
});

describe('[core:field-value-other-workspace] nothing crosses workspaces', () => {
  it('[core:field-value-other-workspace] a task, field and option from another workspace are not_found, unknown_field and unknown_option, without leaking anything', async () => {
    const other = await createCoreFixture(testDb.db, 'Another workspace of the values');
    const theirTask = await createTaskViaCore(testDb.db, { workspaceId: other.workspaceId, actorId: other.actorId, listId: other.listId, title: 'Theirs' });
    const theirs = await field('Theirs', 'dropdown', ['Purple'], [other.listId], other.ctx);
    const theirOption = theirs.options[0];
    if (theirOption === undefined) throw new Error('options missing');
    await set(theirTask.id, [{ fieldId: theirs.id, value: theirOption.id }], key(), other.ctx);
    const mine = await task('Mine');
    const mineLevel = await field('Level', 'dropdown', ['Lowest']);

    expect(await domainErrorOf(set(theirTask.id, [{ fieldId: mineLevel.id, value: null }]))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(core.listTaskFields(fx.ctx, theirTask.id))).toEqual({ kind: 'not_found', resource: 'task' });
    expect(await domainErrorOf(set(mine.id, [{ fieldId: theirs.id, value: 'x' }]))).toEqual(validation(issue(0, 'fieldId', 'unknown_field')));
    expect(await domainErrorOf(set(mine.id, [{ fieldId: mineLevel.id, value: theirOption.id }]))).toEqual(validation(issue(0, 'value', 'unknown_option')));
    expect(await fieldsOf(mine.id)).toEqual({});
    expect(await fieldsOf(theirTask.id, other.ctx)).toEqual({ [theirs.id]: theirOption.id });
    expect(await valueActivity(mine.id)).toEqual([]);
  });
});

describe('[core:concurrent-field-value] concurrent writes', () => {
  it('[core:concurrent-field-value] the removal of the option in progress makes the writer wait and, once confirmed, the id becomes unknown_option, with no database error', async () => {
    const target = await task();
    const level = await field('Level', 'dropdown', ['Lowest', 'Highest']);
    const [low, high] = level.options;
    if (low === undefined || high === undefined) throw new Error('options missing');
    const removing = await holdLock(testDb.db, async (tx) => {
      await tx.execute(`SELECT id FROM field_defs WHERE id = '${level.id}' FOR UPDATE`);
      await tx.delete(fieldOptions).where(eq(fieldOptions.id, high.id));
    });
    const writing = domainErrorOf(set(target.id, [{ fieldId: level.id, value: high.id }]));
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'whoever writes waits for the removal',
    });
    await removing.release();

    expect(await writing).toEqual(validation(issue(0, 'value', 'unknown_option')));
    expect(await storedRows(target.id)).toEqual([]);
    expect((await set(target.id, [{ fieldId: level.id, value: low.id }])).response.fields).toEqual({ [level.id]: low.id });
  });

  it('[core:concurrent-field-value] whoever writes with the field locked makes the option removal wait, and the value goes out through the cascade', async () => {
    const target = await task();
    const level = await field('Level', 'dropdown', ['Lowest', 'Highest']);
    const [low, high] = level.options;
    if (low === undefined || high === undefined) throw new Error('options missing');
    const writing = await holdLock(testDb.db, async (tx) => {
      await tx.execute(`SELECT id FROM field_defs WHERE id = '${level.id}' FOR KEY SHARE`);
      await tx.insert(fieldValues).values({ workspaceId: fx.workspaceId, itemId: target.id, fieldId: level.id, fieldType: 'dropdown', optionId: high.id });
    });
    const removing = core.updateField(fx.ctx, level.id, { options: [{ id: low.id, label: low.label, color: low.color }] }, key());
    await waitFor(async () => (await waitingSessions(testDb.pool, 'transactionid')) + (await waitingSessions(testDb.pool, 'tuple')) >= 1, {
      timeoutMs: 10_000,
      description: 'the removal waits for whoever writes',
    });
    await writing.release();

    expect((await removing).response.options.map((option) => option.id)).toEqual([low.id]);
    expect(await fieldsOf(target.id)).toEqual({});
    expect(await storedRows(target.id)).toEqual([]);
  });

  it('[core:concurrent-field-value] writing the dropdown and removing the option at the same time end coherent: never a database error nor an option value that does not exist', async () => {
    for (let round = 0; round < 8; round += 1) {
      const target = await task(`Round ${String(round)}`);
      const level = await field(`Level ${String(round)}`, 'dropdown', ['Lowest', 'Highest']);
      const [low, high] = level.options;
      if (low === undefined || high === undefined) throw new Error('options missing');
      const [write, remove] = await Promise.allSettled([
        set(target.id, [{ fieldId: level.id, value: high.id }]),
        core.updateField(fx.ctx, level.id, { options: [{ id: low.id, label: low.label, color: low.color }] }, key()),
      ]);

      expect(remove.status, `removal of the round ${String(round)}`).toBe('fulfilled');
      if (write.status === 'rejected') {
        expect(write.reason).toBeInstanceOf(DomainFailure);
        expect(write.reason instanceof DomainFailure ? write.reason.error : null).toEqual(validation(issue(0, 'value', 'unknown_option')));
      }
      expect(await fieldsOf(target.id)).toEqual({});
      expect(await storedRows(target.id)).toEqual([]);
    }
  });

  it('[core:concurrent-field-value] the field deletion and a simultaneous write end coherent: written and then deleted, or unknown_field', async () => {
    for (let round = 0; round < 6; round += 1) {
      const target = await task(`Deletion ${String(round)}`);
      const client = await field(`Client ${String(round)}`, 'text');
      const [write, remove] = await Promise.allSettled([set(target.id, [{ fieldId: client.id, value: 'x' }]), core.deleteField(fx.ctx, client.id, key())]);

      expect(remove.status).toBe('fulfilled');
      if (write.status === 'rejected') {
        expect(write.reason instanceof DomainFailure ? write.reason.error : write.reason).toEqual(validation(issue(0, 'fieldId', 'unknown_field')));
      }
      expect(await storedRows(target.id)).toEqual([]);
    }
  });

  it('[core:concurrent-field-value] two writes to the same field end with one of the values and the chained activity (the second\'s before is the first\'s after)', async () => {
    for (let round = 0; round < 4; round += 1) {
      const target = await task(`Two ${String(round)}`);
      const client = await field(`Client ${String(round)}`, 'text');
      await Promise.all([set(target.id, [{ fieldId: client.id, value: 'A' }]), set(target.id, [{ fieldId: client.id, value: 'B' }])]);

      const entries = await valueActivity(target.id);
      expect(entries).toHaveLength(2);
      const first = entries.find((entry) => JSON.stringify(entry.before).includes('"value":null'));
      const second = entries.find((entry) => entry !== first);
      expect(first).toBeDefined();
      expect(second?.before).toEqual(first?.after);
      expect(['A', 'B']).toContain(await fieldsOf(target.id).then((fields) => fields[client.id]));
      expect(await storedRows(target.id)).toHaveLength(1);
    }
  });

  it('[core:concurrent-field-value] the write and moving the task to a list without the field end coherent: written and hidden, or field_not_active', async () => {
    for (let round = 0; round < 4; round += 1) {
      const target = await task(`Move ${String(round)}`);
      const client = await field(`Client ${String(round)}`, 'text');
      const [write, move] = await Promise.allSettled([
        set(target.id, [{ fieldId: client.id, value: 'x' }]),
        core.moveTasks(fx.ctx, { tasks: [{ taskId: target.id, expectedRevision: target.revision }], toListId: secondListId }, key()),
      ]);

      expect(move.status).toBe('fulfilled');
      if (write.status === 'rejected') {
        expect(write.reason instanceof DomainFailure ? write.reason.error : write.reason).toEqual(validation(issue(0, 'fieldId', 'field_not_active')));
        expect(await storedRows(target.id)).toEqual([]);
      } else {
        expect((await storedRows(target.id)).map((row) => row.text)).toEqual(['x']);
      }
      expect(await fieldsOf(target.id)).toEqual({});
    }
  });
});

describe('[core:batch-tags-and-fields] the value-writing core, called by the batch', () => {
  it('[core:batch-tags-and-fields] applyTaskFields with sessionId writes the activities with the session received, returns before and after, skips the equal one and does not raise the revision', async () => {
    const grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
    const client = await field('Client', 'text');
    const points = await field('Points', 'number');
    const target = await task();
    await set(target.id, [{ fieldId: points.id, value: 3 }]);

    const applied = await inTransaction(testDb.db, async (tx) =>
      applyTaskFields(
        tx,
        parseContext(fx.ctx),
        await core.getTask(fx.ctx, target.id),
        [
          { fieldId: client.id, value: 'ACME' },
          { fieldId: points.id, value: 3 },
        ],
        { traceId: null, sessionId: grant.sessionId },
      ),
    );

    expect(applied).toEqual([{ fieldId: client.id, before: null, after: 'ACME' }]);
    const rows = await testDb.db
      .select({ operation: activity.operation, sessionId: activity.sessionId, revision: activity.revision })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, target.id)))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(rows.filter((row) => row.operation === 'set_field_value')).toEqual([
      { operation: 'set_field_value', sessionId: null, revision: null },
      { operation: 'set_field_value', sessionId: grant.sessionId, revision: null },
    ]);
    expect(await fieldsOf(target.id)).toEqual({ [client.id]: 'ACME', [points.id]: 3 });
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(1);
    await expect(
      inTransaction(testDb.db, async (tx) =>
        applyTaskFields(tx, parseContext(fx.ctx), await core.getTask(fx.ctx, target.id), [{ fieldId: points.id, value: 'x' }], { traceId: null, sessionId: null }),
      ),
    ).rejects.toBeInstanceOf(DomainFailure);
  });
});
