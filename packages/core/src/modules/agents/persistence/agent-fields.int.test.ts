import { activity, fieldValues } from '@physalis/db';
import {
  createCoreFixture,
  createField,
  createList,
  createTaskViaCore,
  domainErrorOf,
  grantAgentSession,
  openTestDb,
  sessionUsage,
  taskState,
  type AgentGrant,
  type CoreFixture,
  type TestDb,
} from '@physalis/testing';
import { and, asc, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ApiCore as Core } from '../../../api-core.ts';
import { createCore } from '../../../create-core.ts';

let testDb: TestDb;
let core: Core;
let fx: CoreFixture;
let grant: AgentGrant;
let text: string;
let number: string;
let date: string;
let dropdown: string;
let high: string;
let low: string;

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
});

afterAll(async () => {
  await testDb.dispose();
});

beforeEach(async () => {
  fx = await createCoreFixture(testDb.db, 'Workspace for fields from the agent');
  grant = await grantAgentSession(testDb.db, { ctx: fx.ctx, agentActorId: fx.agentActorId });
  const active = { workspaceId: fx.workspaceId, listIds: [fx.listId] };
  text = (await createField(testDb.db, { ...active, name: 'Client', type: 'text' })).field.id;
  number = (await createField(testDb.db, { ...active, name: 'Points', type: 'number' })).field.id;
  date = (await createField(testDb.db, { ...active, name: 'Delivery', type: 'date' })).field.id;
  const level = await createField(testDb.db, { ...active, name: 'Level', type: 'dropdown', options: [{ label: 'Lowest' }, { label: 'Highest' }] });
  dropdown = level.field.id;
  low = level.options[0]?.id ?? '';
  high = level.options[1]?.id ?? '';
});

const key = () => randomUUID();
const newTask = () => createTaskViaCore(testDb.db, { workspaceId: fx.workspaceId, actorId: fx.actorId, listId: fx.listId, title: 'Task' });
const valuesOf = async (taskId: string) => (await core.listTaskFields(fx.ctx, taskId)).fields;
const used = async () => (await sessionUsage(testDb.db, grant.sessionId)).used.update_task;
const set = (taskId: string, revision: number, values: { fieldId: string; value: string | number | null }[], idempotencyKey = key()) =>
  core.agentSetTaskFields(grant.ctx, taskId, { expectedRevision: revision, values }, idempotencyKey);

describe('[core:agent-fields] the agent\'s set_task_fields', () => {
  it('[core:agent-fields] writes text, number, date and dropdown at once: the revision goes up by 1, the response carries the values and each field has its own activity with the session', async () => {
    const target = await newTask();

    const { response, replayed } = await set(target.id, 1, [
      { fieldId: text, value: '  Acme  ' },
      { fieldId: number, value: 12.5 },
      { fieldId: date, value: '2026-11-21' },
      { fieldId: dropdown, value: high },
    ]);

    expect(replayed).toBe(false);
    expect(response).toMatchObject({ id: target.id, ref: target.ref, revision: 2 });
    expect(response.fields).toEqual({ [text]: 'Acme', [number]: 12.5, [date]: '2026-11-21', [dropdown]: high });
    expect(await valuesOf(target.id)).toEqual(response.fields);
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(2);
    const rows = await testDb.db
      .select({ operation: activity.operation, before: activity.before, after: activity.after, revision: activity.revision, sessionId: activity.sessionId, actorId: activity.actorId })
      .from(activity)
      .where(and(eq(activity.workspaceId, fx.workspaceId), eq(activity.itemId, target.id), eq(activity.operation, 'set_field_value')))
      .orderBy(asc(activity.createdAt), asc(activity.id));
    expect(rows).toHaveLength(4);
    expect(rows.every((row) => row.revision === 2 && row.sessionId === grant.sessionId && row.actorId === fx.agentActorId)).toBe(true);
    const level = rows.find((row) => JSON.stringify(row.after).includes('Highest'));
    expect(level?.after).toMatchObject({ type: 'dropdown', value: 'Highest', optionId: high });
    expect(level?.before).toMatchObject({ value: null, optionId: null });
    expect(await used()).toBe(1);
  });

  it('[core:agent-fields] null clears the field, and a value equal to the current one writes nothing and does not bump the revision', async () => {
    const target = await newTask();
    await set(target.id, 1, [
      { fieldId: text, value: 'Acme' },
      { fieldId: dropdown, value: low },
    ]);

    const cleared = await set(target.id, 2, [
      { fieldId: text, value: null },
      { fieldId: dropdown, value: low },
      { fieldId: number, value: null },
    ]);

    expect(cleared.response.revision).toBe(3);
    expect(cleared.response.fields).toEqual({ [dropdown]: low });
    expect((await testDb.db.select({ id: fieldValues.fieldId }).from(fieldValues).where(eq(fieldValues.itemId, target.id))).length).toBe(1);

    const empty = await newTask();
    expect((await set(empty.id, 1, [{ fieldId: text, value: null }])).response).toMatchObject({ revision: 1, fields: {} });

    const same = await set(target.id, 3, [{ fieldId: dropdown, value: low }]);
    expect(same.response.revision).toBe(3);
    expect(await used()).toBe(4);
  });

  it('[core:agent-fields] an invalid value brings the whole request down, pointed at values[i], writing nothing, without bumping the revision and without debiting', async () => {
    const target = await newTask();
    const other = await createCoreFixture(testDb.db, 'Another workspace of the fields');
    const foreign = (await createField(testDb.db, { workspaceId: other.workspaceId, name: 'From other workspace', type: 'text', listIds: [other.listId] })).field.id;
    const inactive = (await createField(testDb.db, { workspaceId: fx.workspaceId, name: 'From another list', type: 'text', listIds: [(await createList(testDb.db, { workspaceId: fx.workspaceId, spaceId: fx.spaceId })).list.id] })).field.id;

    const error = await domainErrorOf(
      set(target.id, 1, [
        { fieldId: text, value: 1 },
        { fieldId: number, value: 'twelve' },
        { fieldId: date, value: '2026-02-30' },
        { fieldId: dropdown, value: randomUUID() },
        { fieldId: inactive, value: 'x' },
        { fieldId: foreign, value: 'x' },
      ]),
    );

    expect(error).toEqual({
      kind: 'validation',
      issues: [
        { path: ['values', 0, 'value'], code: 'invalid_value' },
        { path: ['values', 1, 'value'], code: 'invalid_value' },
        { path: ['values', 2, 'value'], code: 'invalid_value' },
        { path: ['values', 3, 'value'], code: 'unknown_option' },
        { path: ['values', 4, 'fieldId'], code: 'field_not_active' },
        { path: ['values', 5, 'fieldId'], code: 'unknown_field' },
      ],
    });
    expect(await valuesOf(target.id)).toEqual({});
    expect((await taskState(testDb.db, fx.workspaceId, target.id)).revision).toBe(1);
    expect(await used()).toBe(0);
  });

  it('[core:agent-fields] a repeated field, an empty list, a different revision and an archived task are refused; a repeat with the same key returns the stored response', async () => {
    const target = await newTask();
    const repeated = await domainErrorOf(set(target.id, 1, [{ fieldId: text, value: 'a' }, { fieldId: text, value: 'b' }]));
    expect(repeated).toEqual({ kind: 'validation', issues: [{ path: ['values', 1, 'fieldId'], code: 'duplicate_field' }] });
    expect(await domainErrorOf(set(target.id, 1, []))).toMatchObject({ kind: 'validation' });
    expect(await domainErrorOf(set(target.id, 9, [{ fieldId: text, value: 'a' }]))).toEqual({ kind: 'conflict', reason: 'revision' });

    const idempotencyKey = key();
    const first = await set(target.id, 1, [{ fieldId: text, value: 'a' }], idempotencyKey);
    const second = await set(target.id, 1, [{ fieldId: text, value: 'a' }], idempotencyKey);
    expect(second).toEqual({ response: first.response, replayed: true });
    expect(await used()).toBe(1);

    await core.archiveTasks(fx.ctx, { tasks: [{ taskId: target.id, expectedRevision: 2 }] }, key());
    expect(await domainErrorOf(set(target.id, 3, [{ fieldId: text, value: 'b' }]))).toEqual({ kind: 'validation', issues: [{ path: ['taskId'], code: 'task_archived' }] });
  });
});
