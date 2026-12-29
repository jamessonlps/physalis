import { it, expect, describe } from 'vitest';
import { NATIVE_FIELD_NAMES as CONTRACT_NATIVE_NAMES, nativeFieldNameOf as contractNativeFieldNameOf } from '@physalis/contracts';
import { NATIVE_FIELD_NAMES as UI_NATIVE_NAMES, nativeFieldNameOf as uiNativeFieldNameOf, type CustomFieldDraft } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { deleteField } from '../endpoints/fields';
import { fieldKeys, keysAffectedByFieldWrite } from '../query-keys/field';
import { queryKeys, keysAffectedByTaskWrite } from '../query-keys/index';
import { viewKeys } from '../query-keys/view';
import { fetchFields, createField, updateField } from './fields';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const FIELD = '00000000-0000-4000-8000-000000000b01';
const OPTION_A = '00000000-0000-4000-8000-000000000c01';
const OPTION_B = '00000000-0000-4000-8000-000000000c02';
const OPTION_C = '00000000-0000-4000-8000-000000000c03';
const LIST_A = '00000000-0000-4000-8000-000000000d01';
const LIST_B = '00000000-0000-4000-8000-000000000d02';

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

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

const DROPDOWN = {
  id: FIELD,
  name: 'Urgency',
  type: 'dropdown',
  options: [
    { id: OPTION_A, label: 'High', color: 'red' },
    { id: OPTION_B, label: 'Low', color: 'green' },
  ],
  listIds: [LIST_A],
};

const DRAFT: CustomFieldDraft = {
  name: 'Urgency',
  type: 'dropdown',
  options: [
    { id: OPTION_A, label: 'High', color: 'red' },
    { id: 'new-option-1', label: 'Medium', color: 'orange' },
  ],
  listIds: [LIST_A, LIST_B],
};

describe('[web-api:fields] field definitions client', () => {
  it('[web-api:fields] reads the registry with each field’s usage, the options in order and the active lists', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [{ ...DROPDOWN, taskCount: 3 }, { id: OPTION_C, name: 'Hours', type: 'number', options: [], listIds: [], taskCount: 0 }] }),
    );

    const usage = await fetchFields(api, WS);

    expect(usage).toEqual([
      { field: { id: FIELD, name: 'Urgency', type: 'dropdown', options: DROPDOWN.options, listIds: [LIST_A] }, taskCount: 3 },
      { field: { id: OPTION_C, name: 'Hours', type: 'number', options: [], listIds: [] }, taskCount: 0 },
    ]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([['GET', `/api/workspaces/${WS}/fields`]]);
  });

  it('[web-api:fields] each write builds the request with the method, the path, the body and the Idempotency-Key, and returns the field the API saved', async () => {
    const { api, calls } = recordingClient(
      json(201, { ...DROPDOWN, options: [{ id: OPTION_A, label: 'High', color: 'red' }, { id: OPTION_B, label: 'Medium', color: 'orange' }], listIds: [LIST_A, LIST_B] }),
      json(200, DROPDOWN),
      json(200, { id: FIELD }),
    );

    const created = await createField(api, WS, DRAFT);
    const updated = await updateField(api, WS, FIELD, DRAFT, [OPTION_A]);
    await deleteField(api, WS, FIELD);

    expect(created.id).toBe(FIELD);
    expect(created.options.map((option) => option.label)).toEqual(['High', 'Medium']);
    expect(updated).toEqual({ id: FIELD, name: 'Urgency', type: 'dropdown', options: DROPDOWN.options, listIds: [LIST_A] });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: `/api/workspaces/${WS}/fields`,
        body: { name: 'Urgency', type: 'dropdown', options: [{ label: 'High', color: 'red' }, { label: 'Medium', color: 'orange' }], listIds: [LIST_A, LIST_B] },
        key: 'key-1',
      },
      {
        method: 'PATCH',
        url: `/api/workspaces/${WS}/fields/${FIELD}`,
        body: { name: 'Urgency', options: [{ id: OPTION_A, label: 'High', color: 'red' }, { label: 'Medium', color: 'orange' }], listIds: [LIST_A, LIST_B] },
        key: 'key-2',
      },
      { method: 'DELETE', url: `/api/workspaces/${WS}/fields/${FIELD}`, body: undefined, key: 'key-3' },
    ]);
  });

  it('[web-api:fields] the field PATCH that is not a dropdown carries neither options nor the type', async () => {
    const { api, calls } = recordingClient(json(200, { id: FIELD, name: 'Client', type: 'text', options: [], listIds: [] }));

    await updateField(api, WS, FIELD, { name: 'Client', type: 'text', options: [], listIds: [] }, []);

    expect(calls[0]?.body).toEqual({ name: 'Client', listIds: [] });
  });

  it('[web-api:fields] the response outside the contract does not reach the screens', async () => {
    const { api } = recordingClient(json(200, { items: [{ id: 'x', name: 'a', type: 'text', options: [], listIds: [], taskCount: 1 }] }), json(201, { ...DROPDOWN, type: 'boolean' }));

    const read = await rejectionOf(fetchFields(api, WS));
    const write = await rejectionOf(createField(api, WS, DRAFT));

    expect(read).toBeInstanceOf(ApiError);
    expect(read).toMatchObject({ kind: 'invalid-response' });
    expect(write).toMatchObject({ kind: 'invalid-response' });
  });

  it('[web-api:fields] the key changes with the workspace and sits under its prefix; a definition write invalidates the registry and the task queries', () => {
    expect(fieldKeys.all(WS)).toEqual(['workspace', WS, 'fields']);
    expect(fieldKeys.all(WS)).not.toEqual(fieldKeys.all(OTHER_WS));
    expect(fieldKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(keysAffectedByFieldWrite(WS)).toEqual([fieldKeys.all(WS), viewKeys.all(WS), ...keysAffectedByTaskWrite(WS)]);
  });
});

function variants(name: string): string[] {
  const unaccented = name.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return [name, name.toUpperCase(), unaccented, `  ${unaccented.toUpperCase()} `, name.normalize('NFD')];
}

describe('[web-api:native-field-names] the contract’s native-names list covers the interface’s', () => {
  it('[web-api:native-field-names] every name of the interface’s language is in the contract’s list, which has the names of both languages', () => {
    expect(CONTRACT_NATIVE_NAMES).toEqual(expect.arrayContaining([...UI_NATIVE_NAMES]));
    expect(CONTRACT_NATIVE_NAMES).toEqual(expect.arrayContaining(['due date', 'data de vencimento']));
  });

  it('[web-api:native-field-names] the contract’s function gives the same result as the interface’s, for each name with accents, case and spaces swapped', () => {
    for (const native of UI_NATIVE_NAMES) {
      for (const variant of variants(native)) {
        expect(contractNativeFieldNameOf(variant), variant).toBe(uiNativeFieldNameOf(variant));
        expect(contractNativeFieldNameOf(variant), variant).toBe(native);
      }
    }
    for (const other of ['Cliente', 'Estimativa de esforço', '', 'Título do cliente']) {
      expect(contractNativeFieldNameOf(other), other).toBeNull();
      expect(uiNativeFieldNameOf(other), other).toBeNull();
    }
  });
});
