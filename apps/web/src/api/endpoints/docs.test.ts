import { it, expect, describe } from 'vitest';
import { DocSummary } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { queryKeys, keysAffectedByDocWrite } from '../query-keys/index';
import { fetchDocs, fetchDoc, createDoc, NEW_DOC_TITLE, renameDoc } from './docs';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const DOC_B = '00000000-0000-4000-8000-0000000009a2';
const DOC_C = '00000000-0000-4000-8000-0000000009a3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const AGENT = '00000000-0000-4000-8000-0000000000f2';
const GONE = '00000000-0000-4000-8000-0000000000f9';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const summary = (fields: Record<string, unknown> = {}) =>
  DocSummary.parse({
  id: DOC_A,
  ref: 'DOC-1',
  title: 'Notes',
  location: { kind: 'folder', id: FOLDER },
  excerpt: 'Start of the text',
  wordCount: 3,
  revision: 2,
  updatedAt: '2026-11-15T12:00:00.000Z',
  updatedByActorId: AGENT,
  agentEditors: [],
  ...fields,
  });

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  const api = createApiClient({
    createKey: () => 'write-key',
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
const errorBody = (code: string, details?: unknown) => ({ error: { code, message: 'x', traceId: TRACE, ...(details === undefined ? {} : { details }) } });

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('the promise did not fail');
}

describe('[web-api:docs] docs client', () => {
  it('[web-api:docs] reads all the docs pages by cursor, with the maximum limit, in the API order', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [summary({ id: DOC_A, ref: 'DOC-1' })], nextCursor: 'cursor-1' }),
      json(200, { items: [summary({ id: DOC_B, ref: 'DOC-2' })], nextCursor: 'cursor-2' }),
      json(200, { items: [summary({ id: DOC_C, ref: 'DOC-3' })], nextCursor: null }),
    );

    const docs = await fetchDocs(api, WS, null);

    expect(docs.map((doc) => doc.ref)).toEqual(['DOC-1', 'DOC-2', 'DOC-3']);
    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/docs?limit=100`,
      `/api/workspaces/${WS}/docs?limit=100&cursor=cursor-1`,
      `/api/workspaces/${WS}/docs?limit=100&cursor=cursor-2`,
    ]);
  });

  it('[web-api:docs] the location filter goes as spaceId, folderId or listId, and a location that disappeared (404) gives the empty list', async () => {
    const { api, calls } = recordingClient(
      json(200, { items: [], nextCursor: null }),
      json(200, { items: [], nextCursor: null }),
      json(200, { items: [], nextCursor: null }),
      json(404, errorBody('not_found', { resource: 'folder' })),
    );

    await fetchDocs(api, WS, { kind: 'space', id: SPACE });
    await fetchDocs(api, WS, { kind: 'folder', id: FOLDER });
    await fetchDocs(api, WS, { kind: 'list', id: LIST });
    const gone = await fetchDocs(api, WS, { kind: 'folder', id: GONE });

    expect(calls.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/docs?spaceId=${SPACE}&limit=100`,
      `/api/workspaces/${WS}/docs?folderId=${FOLDER}&limit=100`,
      `/api/workspaces/${WS}/docs?listId=${LIST}&limit=100`,
      `/api/workspaces/${WS}/docs?folderId=${GONE}&limit=100`,
    ]);
    expect(gone).toEqual([]);
  });

  it('[web-api:docs] another list failure stays an error, and the 404 of the list without a location too (there is nothing to hide)', async () => {
    const { api } = recordingClient(json(500, errorBody('internal')), json(404, errorBody('not_found', { resource: 'workspace' })));

    expect(await rejectionOf(fetchDocs(api, WS, { kind: 'space', id: SPACE }))).toMatchObject({ kind: 'unavailable' });
    expect(await rejectionOf(fetchDocs(api, WS, null))).toMatchObject({ kind: 'not-found' });
  });

  it('[web-api:docs] opens the doc by ref, with the encoded path; 404 and invalid_locator become null, and another failure stays an error', async () => {
    const opened = { ...summary(), contentMd: '# Notes', createdAt: '2026-11-15T11:00:00.000Z', createdByActorId: ME };
    const { api, calls } = recordingClient(
      json(200, opened),
      json(404, errorBody('not_found', { resource: 'doc' })),
      json(422, errorBody('validation', { issues: [{ path: ['doc'], code: 'invalid_locator' }] })),
      json(422, errorBody('validation', { issues: [{ path: ['body', 'title'], code: 'too_small' }] })),
      json(500, errorBody('internal')),
    );

    const doc = await fetchDoc(api, WS, 'DOC-1');
    const missing = await fetchDoc(api, WS, 'DOC-99');
    const malformed = await fetchDoc(api, WS, 'nothing/..');
    const otherValidation = await rejectionOf(fetchDoc(api, WS, 'DOC-1'));
    const broken = await rejectionOf(fetchDoc(api, WS, 'DOC-1'));

    expect(doc?.contentMd).toBe('# Notes');
    expect(missing).toBeNull();
    expect(malformed).toBeNull();
    expect(otherValidation).toBeInstanceOf(ApiError);
    expect(otherValidation).toMatchObject({ kind: 'validation' });
    expect(broken).toMatchObject({ kind: 'unavailable' });
    expect(calls.map((call) => call.url).slice(0, 3)).toEqual([
      `/api/workspaces/${WS}/docs/DOC-1`,
      `/api/workspaces/${WS}/docs/DOC-99`,
      `/api/workspaces/${WS}/docs/nothing%2F..`,
    ]);
  });

  it('[web-api:docs] creating goes to POST /docs with the default title, the location and the Idempotency-Key, and returns the ref (the doc id in the interface)', async () => {
    const { api, calls } = recordingClient(json(201, { id: DOC_A, ref: 'DOC-7', revision: 1 }), json(201, { id: DOC_B, ref: 'DOC-8', revision: 1 }));

    expect(await createDoc(api, WS, { kind: 'space', id: SPACE })).toBe('DOC-7');
    expect(await createDoc(api, WS, { kind: 'list', id: LIST })).toBe('DOC-8');

    expect(NEW_DOC_TITLE).toBe('Untitled');
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/docs`, body: { title: 'Untitled', location: { kind: 'space', id: SPACE } }, key: 'write-key' },
      { method: 'POST', url: `/api/workspaces/${WS}/docs`, body: { title: 'Untitled', location: { kind: 'list', id: LIST } }, key: 'write-key' },
    ]);
  });

  it('[web-api:chat-web-save] saving the answer as a doc carries the title, the location and the Markdown text, and returns the ref', async () => {
    const { api, calls } = recordingClient(json(201, { id: DOC_A, ref: 'DOC-9', revision: 1 }));

    const contentMd = 'The deadline is Friday [1].\n\n## Sources\n\n- [1] TASK-12 · Review contract (revision 3)';
    expect(await createDoc(api, WS, { kind: 'folder', id: SPACE }, { title: 'The deadline is Friday', contentMd })).toBe('DOC-9');

    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/docs`, body: { title: 'The deadline is Friday', location: { kind: 'folder', id: SPACE }, contentMd }, key: 'write-key' },
    ]);
  });

  it('[web-api:docs] renaming goes to PATCH /docs/{ref} only with the title and the key, and returns the title the API saved', async () => {
    const { api, calls } = recordingClient(json(200, { id: DOC_A, ref: 'DOC-7', title: 'Brand new title', revision: 2 }));

    expect(await renameDoc(api, WS, 'DOC-7', '  Brand new title  ')).toBe('Brand new title');

    expect(calls).toEqual([{ method: 'PATCH', url: `/api/workspaces/${WS}/docs/DOC-7`, body: { title: '  Brand new title  ' }, key: 'write-key' }]);
  });

  it('[web-api:docs] the write failures arrive as typed errors: a location that does not exist gives 404, a key from another request 409, agent 403', async () => {
    const { api } = recordingClient(
      json(404, errorBody('not_found', { resource: 'list' })),
      json(409, errorBody('conflict', { reason: 'idempotency' })),
      json(403, errorBody('forbidden')),
    );

    expect(await rejectionOf(createDoc(api, WS, { kind: 'list', id: GONE }))).toMatchObject({ kind: 'not-found', resource: 'list' });
    expect(await rejectionOf(renameDoc(api, WS, 'DOC-1', 'x'))).toMatchObject({ kind: 'conflict', reason: 'idempotency' });
    expect(await rejectionOf(renameDoc(api, WS, 'DOC-1', 'x'))).toMatchObject({ kind: 'forbidden' });
  });

  it('[web-api:docs] the query keys change with the location, the ref and the workspace, and every write invalidates the docs and the hierarchy', () => {
    const keys = [
      queryKeys.docList(WS, null),
      queryKeys.docList(WS, { kind: 'space', id: SPACE }),
      queryKeys.docList(WS, { kind: 'folder', id: SPACE }),
      queryKeys.docList(WS, { kind: 'list', id: SPACE }),
      queryKeys.docList('other', null),
    ].map((key) => JSON.stringify(key));
    expect(new Set(keys).size).toBe(5);
    expect(queryKeys.docList(WS, { kind: 'space', id: SPACE })).toEqual(queryKeys.docList(WS, { kind: 'space', id: SPACE }));
    expect(queryKeys.doc(WS, 'DOC-1')).not.toEqual(queryKeys.doc(WS, 'DOC-2'));
    expect(queryKeys.doc(WS, 'DOC-1')).not.toEqual(queryKeys.doc('other', 'DOC-1'));
    for (const key of [queryKeys.docList(WS, null), queryKeys.doc(WS, 'DOC-1')]) expect(key.slice(0, 3)).toEqual(queryKeys.docs(WS));
    expect(keysAffectedByDocWrite(WS)).toEqual([queryKeys.docs(WS), queryKeys.hierarchy(WS)]);
  });
});
