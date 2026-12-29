import { ErrorResponse, ItemReferencesOutput, notFound } from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, createTestApp, ORIGIN, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

const DOC_ID = '019a0000-0000-7000-8000-000000007101';
const TASK_ID = '019a0000-0000-7000-8000-000000007102';
const LIST_ID = '019a0000-0000-7000-8000-000000007103';
const URL = (doc: string, query = '') => `/workspaces/${WORKSPACE_ID}/docs/${doc}/references${query}`;

const PAGE = ItemReferencesOutput.parse({
  itemId: DOC_ID,
  items: [{ item: { kind: 'task', id: TASK_ID, ref: 'TASK-3', title: 'Review it', listId: LIST_ID, statusId: LIST_ID, statusGroup: 'active' }, origins: ['mentioned_by'], linkId: null }],
  total: 7,
  nextCursor: 'next',
});

function create(overrides: Partial<ApiCore> = {}) {
  const listDocReferences = vi.fn<ApiCore['listDocReferences']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { listDocReferences, ...overrides } }), listDocReferences };
}

const ctxOf = (response: Response) => ({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') });

describe('[api:doc-references-route] the references panel of a doc', () => {
  it('[api:doc-references-route] the DOC-n ref and the UUID reach the core, with the kind, the cursor and the limit', async () => {
    const { app, listDocReferences } = create();

    const byId = await app.request(URL(DOC_ID), { headers: BEARER });
    const byRef = await app.request(URL('DOC-4', '?kind=task&cursor=next&limit=10'), { headers: BEARER });

    expect(byId.status).toBe(200);
    expect(ItemReferencesOutput.parse(await byId.json())).toEqual(PAGE);
    expect(byRef.status).toBe(200);
    expect(listDocReferences.mock.calls).toEqual([
      [ctxOf(byId), DOC_ID, {}],
      [ctxOf(byRef), 'DOC-4', { kind: 'task', cursor: 'next', limit: 10 }],
    ]);
  });

  it('[api:doc-references-route] an unknown kind or a limit outside 1 to 100 is 422, without calling the core', async () => {
    const { app, listDocReferences } = create();
    for (const [query, field] of [
      ['?kind=file', 'kind'],
      ['?limit=0', 'limit'],
      ['?limit=101', 'limit'],
    ] as const) {
      const response = await app.request(URL(DOC_ID, query), { headers: BEARER });
      expect(response.status).toBe(422);
      expect(ErrorResponse.parse(await response.json()).error.details?.issues?.map((issue) => issue.path)).toEqual([['query', field]]);
    }
    expect(listDocReferences).not.toHaveBeenCalled();
  });

  it('[api:doc-references-route] the not_found of the core is 404 doc, and without a session 401', async () => {
    const { app } = create({ listDocReferences: () => Promise.reject(new DomainFailure(notFound('doc'))) });
    const missing = await app.request(URL('DOC-9'), { headers: BEARER });
    expect(missing.status).toBe(404);
    expect(ErrorResponse.parse(await missing.json()).error.details).toEqual({ resource: 'doc' });
    expect((await app.request(URL(DOC_ID), { headers: { Origin: ORIGIN } })).status).toBe(401);
  });
});
