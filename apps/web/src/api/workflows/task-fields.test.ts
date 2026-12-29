import { it, expect, describe } from 'vitest';
import { DEFAULT_COLUMNS, defaultColumnsFor, type CustomFieldDef, type CustomFieldUsage } from '@physalis/ui';
import { TaskOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { fieldKeys, keysAffectedByFieldValueWrite, keysOfFieldCatalog, keysAffectedByFieldWrite } from '../query-keys/field';
import { queryKeys, keysAffectedByTaskWrite } from '../query-keys/index';
import { viewKeys } from '../query-keys/view';
import { fieldsActiveIn, viewColumns } from './fields';
import { fetchTaskFields, setTaskFields } from './task-fields';
import { saveTaskChanges } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const FIELD_TEXT = '00000000-0000-4000-8000-000000000b01';
const FIELD_NUMBER = '00000000-0000-4000-8000-000000000b02';
const FIELD_DATE = '00000000-0000-4000-8000-000000000b03';
const FIELD_LEVEL = '00000000-0000-4000-8000-000000000b04';
const OPTION_HIGH = '00000000-0000-4000-8000-000000000c01';
const TAG_A = '00000000-0000-4000-8000-000000000a01';

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: '',
    listId: LIST,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ME,
    updatedByActorId: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

const VALUES = { [FIELD_TEXT]: 'Acme', [FIELD_NUMBER]: 12.5, [FIELD_DATE]: '2026-11-16', [FIELD_LEVEL]: OPTION_HIGH };

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

function def(id: string, name: string, type: CustomFieldDef['type'], listIds: string[]): CustomFieldDef {
  return { id, name, type, options: type === 'dropdown' ? [{ id: OPTION_HIGH, label: 'High', color: 'red' }] : [], listIds };
}
const usage = (field: CustomFieldDef, taskCount = 0): CustomFieldUsage => ({ field, taskCount });

describe('[web-api:field-values] client of the task’s field values', () => {
  it('[web-api:field-values] reads the values by ref or id and validates the response', async () => {
    const { api, calls } = recordingClient(json(200, { taskId: TASK, fields: VALUES }), json(200, { taskId: TASK, fields: {} }), json(200, { fields: {} }));

    expect(await fetchTaskFields(api, WS, 'TASK-7')).toEqual(VALUES);
    expect(await fetchTaskFields(api, WS, TASK)).toEqual({});
    expect(await rejectionOf(fetchTaskFields(api, WS, TASK))).toBeInstanceOf(ApiError);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['GET', `/api/workspaces/${WS}/tasks/TASK-7/fields`],
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}/fields`],
      ['GET', `/api/workspaces/${WS}/tasks/${TASK}/fields`],
    ]);
  });

  it('[web-api:field-values] writes one or more changes through the PATCH with the key; null and empty text become null, and returns the values as they were left', async () => {
    const { api, calls } = recordingClient(json(200, { taskId: TASK, fields: VALUES }), json(200, { taskId: TASK, fields: { [FIELD_NUMBER]: 3 } }));

    const written = await setTaskFields(api, WS, TASK, { [FIELD_TEXT]: 'Acme', [FIELD_NUMBER]: 12.5, [FIELD_DATE]: '2026-11-16', [FIELD_LEVEL]: OPTION_HIGH });
    const cleared = await setTaskFields(api, WS, TASK, { [FIELD_TEXT]: '', [FIELD_LEVEL]: null, [FIELD_NUMBER]: 3 });

    expect(written).toEqual(VALUES);
    expect(cleared).toEqual({ [FIELD_NUMBER]: 3 });
    expect(calls).toEqual([
      {
        method: 'PATCH',
        url: `/api/workspaces/${WS}/tasks/${TASK}/fields`,
        body: {
          changes: [
            { fieldId: FIELD_TEXT, value: 'Acme' },
            { fieldId: FIELD_NUMBER, value: 12.5 },
            { fieldId: FIELD_DATE, value: '2026-11-16' },
            { fieldId: FIELD_LEVEL, value: OPTION_HIGH },
          ],
        },
        key: 'key-1',
      },
      {
        method: 'PATCH',
        url: `/api/workspaces/${WS}/tasks/${TASK}/fields`,
        body: {
          changes: [
            { fieldId: FIELD_TEXT, value: null },
            { fieldId: FIELD_LEVEL, value: null },
            { fieldId: FIELD_NUMBER, value: 3 },
          ],
        },
        key: 'key-2',
      },
    ]);
  });

  it('[web-api:field-values] a response outside the contract is refused, and the field’s 422 rises as a validation error', async () => {
    const { api } = recordingClient(json(200, { taskId: TASK, fields: { [FIELD_TEXT]: null } }), apiError(422, 'validation', { issues: [{ path: ['changes', 0, 'fieldId'], code: 'field_not_active' }] }));

    expect(await rejectionOf(setTaskFields(api, WS, TASK, { [FIELD_TEXT]: 'x' }))).toMatchObject({ kind: 'invalid-response' });
    expect(await rejectionOf(setTaskFields(api, WS, TASK, { [FIELD_TEXT]: 'x' }))).toMatchObject({ kind: 'validation', issues: [{ code: 'field_not_active' }] });
  });

  it('[web-api:field-values] the keys change with the workspace and the task, sit under the task key, and a value write invalidates the task queries and the registry', () => {
    expect(fieldKeys.task(WS, TASK)).toEqual(['workspace', WS, 'task', TASK, 'fields']);
    expect(fieldKeys.task(WS, TASK)).not.toEqual(fieldKeys.task(OTHER_WS, TASK));
    expect(fieldKeys.task(WS, TASK)).not.toEqual(fieldKeys.task(WS, 'TASK-7'));
    expect(fieldKeys.task(WS, TASK).slice(0, 4)).toEqual(queryKeys.task(WS, TASK));
    expect(keysAffectedByFieldValueWrite(WS)).toEqual([...keysAffectedByTaskWrite(WS), fieldKeys.all(WS)]);
    expect(keysOfFieldCatalog(WS)).toEqual([fieldKeys.all(WS)]);
    expect(keysAffectedByFieldWrite(WS)).toEqual([fieldKeys.all(WS), viewKeys.all(WS), ...keysAffectedByTaskWrite(WS)]);
    expect(keysAffectedByFieldValueWrite(WS)).not.toEqual(keysAffectedByFieldValueWrite(OTHER_WS));
  });
});

describe('[web-api:list-fields] the list’s fields and columns', () => {
  const text = def(FIELD_TEXT, 'Client', 'text', [LIST, OTHER_LIST]);
  const number = def(FIELD_NUMBER, 'Effort', 'number', [OTHER_LIST]);
  const level = def(FIELD_LEVEL, 'Level', 'dropdown', [LIST]);

  it('[web-api:list-fields] only the fields active on the list, in the registry order', () => {
    const catalog = [usage(level, 2), usage(number), usage(text, 1)];

    expect(fieldsActiveIn(catalog, LIST)).toEqual([level, text]);
    expect(fieldsActiveIn(catalog, OTHER_LIST)).toEqual([number, text]);
    expect(fieldsActiveIn(catalog, '00000000-0000-4000-8000-0000000000c9')).toEqual([]);
    expect(fieldsActiveIn(catalog, undefined)).toEqual([]);
    expect(fieldsActiveIn([], LIST)).toEqual([]);
  });

  it('[web-api:list-fields] the default columns carry field:<id> for the active ones before "Updated by", and they equal the design’s', () => {
    const active = [level, text];

    expect(viewColumns(null, active, DEFAULT_COLUMNS)).toEqual(['priority', 'due', 'estimate', 'type', 'tags', `field:${FIELD_LEVEL}`, `field:${FIELD_TEXT}`, 'updated-by']);
    expect(viewColumns(null, active, DEFAULT_COLUMNS)).toEqual(defaultColumnsFor(active));
    expect(viewColumns(null, [], DEFAULT_COLUMNS)).toEqual([...DEFAULT_COLUMNS]);
    expect(viewColumns(null, active, ['priority', 'due'])).toEqual(['priority', 'due']);
  });

  it('[web-api:list-fields] the saved column of a field that the list no longer activates goes out; the others stay in the chosen order', () => {
    const chosen = [`field:${FIELD_NUMBER}`, 'due', `field:${FIELD_TEXT}`, 'priority', `field:${FIELD_TEXT}`] as const;

    expect(viewColumns(chosen, [text], DEFAULT_COLUMNS)).toEqual(['due', `field:${FIELD_TEXT}`, 'priority']);
    expect(viewColumns(chosen, [], DEFAULT_COLUMNS)).toEqual(['due', 'priority']);
    expect(viewColumns(['due'], [text, level], DEFAULT_COLUMNS)).toEqual(['due']);
  });
});

describe('[web-api:save-task-fields] saving the edit with field values', () => {
  const PATCH_URL = `/api/workspaces/${WS}/tasks/${TASK}`;
  const FIELDS_URL = `${PATCH_URL}/fields`;
  const TAGS_URL = `${PATCH_URL}/tags`;

  it('[web-api:save-task-fields] a mixed patch goes to the PATCH and then to the content routes (tags and fields), each with its own key', async () => {
    const { api, calls } = recordingClient(
      json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }),
      json(200, { id: TASK, ref: 'TASK-7', tagIds: [TAG_A] }),
      json(200, { taskId: TASK, fields: { [FIELD_TEXT]: 'Acme' } }),
    );

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { priority: 'urgent', tagIds: [TAG_A], fields: { [FIELD_TEXT]: 'Acme' } }, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'saved', task: { revision: 6 } });
    expect(calls).toEqual([
      { method: 'PATCH', url: PATCH_URL, body: { expectedRevision: 5, changes: { priority: 'urgent' } }, key: 'key-1' },
      { method: 'PUT', url: TAGS_URL, body: { tagIds: [TAG_A] }, key: 'key-2' },
      { method: 'PATCH', url: FIELDS_URL, body: { changes: [{ fieldId: FIELD_TEXT, value: 'Acme' }] }, key: 'key-3' },
    ]);
    const fieldsOnly = recordingClient(json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }), json(200, { taskId: TASK, fields: {} }));
    expect(await saveTaskChanges(fieldsOnly.api, WS, { taskId: TASK, patch: { priority: 'urgent', fields: { [FIELD_TEXT]: null } }, expectedRevision: 5 }, ME)).toMatchObject({ kind: 'saved' });
    expect(fieldsOnly.calls.map((call) => [call.method, call.url])).toEqual([
      ['PATCH', PATCH_URL],
      ['PATCH', FIELDS_URL],
    ]);
  });

  it('[web-api:save-task-fields] only fields in the patch: no task PATCH, straight to the route, with no new revision', async () => {
    const { api, calls } = recordingClient(json(200, { taskId: TASK, fields: { [FIELD_NUMBER]: 3 } }));

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch: { fields: { [FIELD_NUMBER]: 3 } }, expectedRevision: 5 }, ME);

    expect(outcome).toEqual({ kind: 'content-saved' });
    expect(calls).toEqual([{ method: 'PATCH', url: FIELDS_URL, body: { changes: [{ fieldId: FIELD_NUMBER, value: 3 }] }, key: 'key-1' }]);
  });

  it('[web-api:save-task-fields] tags and fields without a PATCH: the two routes, and the failure of one does not prevent the other', async () => {
    const both = recordingClient(json(200, { id: TASK, ref: 'TASK-7', tagIds: [] }), json(200, { taskId: TASK, fields: {} }));
    const tagsFail = recordingClient(apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }), json(200, { taskId: TASK, fields: {} }));
    const bothFail = recordingClient(
      apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }),
      apiError(422, 'validation', { issues: [{ path: ['changes', 0, 'value'], code: 'invalid_value' }] }),
    );
    const patch = { tagIds: [], fields: { [FIELD_TEXT]: 'a' } };

    expect(await saveTaskChanges(both.api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME)).toEqual({ kind: 'content-saved' });
    expect(both.calls.map((call) => call.method)).toEqual(['PUT', 'PATCH']);
    expect(await saveTaskChanges(tagsFail.api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME)).toMatchObject({ kind: 'tags-failed', task: null, error: { kind: 'validation' } });
    expect(tagsFail.calls.map((call) => call.method)).toEqual(['PUT', 'PATCH']);
    const first = await saveTaskChanges(bothFail.api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);
    expect(first).toMatchObject({ kind: 'tags-failed', task: null });
    expect(bothFail.calls).toHaveLength(2);
  });

  it('[web-api:save-task-fields] the fields’ failure after the PATCH comes back with the saved revision and the part that failed; the tags’ failure does not prevent the fields', async () => {
    const fieldsFail = recordingClient(
      json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }),
      apiError(422, 'validation', { issues: [{ path: ['changes', 0, 'fieldId'], code: 'field_not_active' }] }),
    );
    const tagsFail = recordingClient(
      json(200, { ...task({ revision: 6, priority: 'urgent' }), spawnedRef: null }),
      apiError(422, 'validation', { issues: [{ path: ['tagIds', 0], code: 'unknown_tag' }] }),
      json(200, { taskId: TASK, fields: { [FIELD_TEXT]: 'a' } }),
    );
    const patch = { priority: 'urgent' as const, tagIds: [TAG_A], fields: { [FIELD_TEXT]: 'a' } };

    const fields = await saveTaskChanges(fieldsFail.api, WS, { taskId: TASK, patch: { priority: 'urgent', fields: patch.fields }, expectedRevision: 5 }, ME);
    const tags = await saveTaskChanges(tagsFail.api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);

    expect(fields).toMatchObject({ kind: 'fields-failed', task: { revision: 6 }, error: { kind: 'validation', traceId: TRACE } });
    expect(tags).toMatchObject({ kind: 'tags-failed', task: { revision: 6 } });
    expect(tagsFail.calls.map((call) => call.method)).toEqual(['PATCH', 'PUT', 'PATCH']);
  });

  it('[web-api:save-task-fields] only fields on an archived task, or one that disappeared, gives its end; another fields failure comes back as fields-failed, without a revision', async () => {
    const archived = recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }));
    const gone = recordingClient(apiError(404, 'not_found', { resource: 'task' }));
    const stale = recordingClient(apiError(422, 'validation', { issues: [{ path: ['changes', 0, 'value'], code: 'unknown_option' }] }));
    const request = { taskId: TASK, patch: { fields: { [FIELD_LEVEL]: OPTION_HIGH } }, expectedRevision: 5 };

    expect(await saveTaskChanges(archived.api, WS, request, ME)).toEqual({ kind: 'archived' });
    expect(await saveTaskChanges(gone.api, WS, request, ME)).toEqual({ kind: 'not-found' });
    expect(await saveTaskChanges(stale.api, WS, request, ME)).toMatchObject({ kind: 'fields-failed', task: null, error: { kind: 'validation' } });
  });

  it('[web-api:save-task-fields] the revision conflict carries the whole patch, fields included, and saves no field', async () => {
    const { api, calls } = recordingClient(
      apiError(409, 'conflict', { reason: 'revision' }),
      json(200, task({ revision: 7 })),
      json(200, { items: [], nextCursor: null }),
    );
    const patch = { title: 'Paint blue', fields: { [FIELD_TEXT]: 'Acme' } };

    const outcome = await saveTaskChanges(api, WS, { taskId: TASK, patch, expectedRevision: 5 }, ME);

    expect(outcome).toMatchObject({ kind: 'conflict', revision: 7 });
    expect(outcome.kind === 'conflict' ? outcome.pending : null).toBe(patch);
    expect(calls.map((call) => call.method)).toEqual(['PATCH', 'GET', 'GET']);
  });
});
