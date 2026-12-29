import { HierarchyOutput } from '@physalis/contracts';
import { QueryClient } from '@tanstack/react-query';
import type { HierarchyMoveRequest } from '@physalis/ui';
import { describe, expect, it, vi } from 'vitest';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { moveDoc } from '../endpoints/docs';
import { moveFolder, moveList, reorderSpace } from '../endpoints/hierarchy';
import { moveFailureText, moveRefusalText, moveToastText, MOVE_FAILED_TITLE, MOVE_UNDO_LABEL, MOVE_UNDONE_TEXT } from '../presenters/structure-move';
import { archivedKeys } from '../query-keys/archive';
import { archivedDocKeys } from '../query-keys/archived-docs';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByContainerMove, keysAffectedByDocMove, keysAffectedBySpaceReorder, STRUCTURE_MOVE_INVALIDATIONS } from '../query-keys/structure-move';
import { trashKeys } from '../query-keys/trash';
import {
  classifyMoveError,
  createStructureMoveQueue,
  destinationNameOf,
  hierarchyWithMoved,
  moveStructure,
  sendStructureMove,
  treePlaceOf,
  undoPlanOf,
  withCurrentPolicy,
  type StructureMoveEnv,
} from './structure-move';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const S1 = '00000000-0000-4000-8000-0000000000a1';
const S2 = '00000000-0000-4000-8000-0000000000a2';
const F1 = '00000000-0000-4000-8000-0000000000b1';
const F2 = '00000000-0000-4000-8000-0000000000b2';
const SUB = '00000000-0000-4000-8000-0000000000b3';
const L1 = '00000000-0000-4000-8000-0000000000c1';
const L2 = '00000000-0000-4000-8000-0000000000c2';
const L3 = '00000000-0000-4000-8000-0000000000c3';
const D1 = '00000000-0000-4000-8000-0000000000d1';
const D2 = '00000000-0000-4000-8000-0000000000d2';
const D3 = '00000000-0000-4000-8000-0000000000d3';

const list = (id: string, name: string, docs: { id: string; ref: string; title: string }[] = []) => ({ id, name, openCount: 0, statuses: [], docs });

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: S1,
      name: 'Personal',
      folders: [
        { id: F1, name: 'Home', folders: [{ id: SUB, name: 'Kitchen', folders: [], lists: [], docs: [] }], lists: [list(L1, 'Renovation'), list(L2, 'Shopping', [{ id: D3, ref: 'DOC-3', title: 'Budget' }])], docs: [] },
        { id: F2, name: 'Trips', folders: [], lists: [], docs: [] },
      ],
      lists: [list(L3, 'Loose')],
      docs: [
        { id: D1, ref: 'DOC-1', title: 'View' },
        { id: D2, ref: 'DOC-2', title: 'Notes' },
      ],
    },
    { id: S2, name: 'Journal', folders: [], lists: [], docs: [] },
  ],
});

const move = (request: Partial<HierarchyMoveRequest> & Pick<HierarchyMoveRequest, 'kind' | 'id'>): HierarchyMoveRequest => ({
  parent: null,
  beforeId: null,
  afterId: null,
  policyChange: null,
  ...request,
});

const names = (hierarchy: HierarchyOutput) =>
  hierarchy.spaces.map((space) => ({
    space: space.name,
    folders: space.folders.map((folder) => [folder.name, folder.folders.map((child) => child.name), folder.lists.map((item) => [item.name, item.docs.map((doc) => doc.ref)])]),
    lists: space.lists.map((item) => item.name),
    docs: space.docs.map((doc) => doc.ref),
  }));

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details: Record<string, unknown> = {}) => json(status, { error: { code, message: 'Error.', traceId: TRACE, details } });

function harness(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => {
      keys += 1;
      return `key-${String(keys)}`;
    },
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      const call: Call = {
        method: init?.method ?? 'GET',
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      };
      calls.push(call);
      return Promise.resolve(handler(call));
    },
  });
  return { api, calls };
}

function setup(handler: (call: Call) => Response | Promise<Response>, options: { cached?: boolean; localOnly?: string[] } = {}) {
  const queryClient = new QueryClient();
  if (options.cached !== false) queryClient.setQueryData(queryKeys.hierarchy(WS), HIERARCHY);
  const { api, calls } = harness(handler);
  const readLocalOnly = vi.fn(() => Promise.resolve(new Set(options.localOnly ?? [])));
  const env: StructureMoveEnv = { client: api, queryClient, queue: createStructureMoveQueue(), workspaceId: WS, readLocalOnly };
  const cached = () => queryClient.getQueryData<HierarchyOutput>(queryKeys.hierarchy(WS));
  return { env, calls, queryClient, cached, readLocalOnly };
}

const url = (...segments: string[]) => `/api/workspaces/${WS}/${segments.join('/')}`;

describe('[web-api:move-structure] the endpoints of the four moves', () => {
  it('[web-api:move-structure] each one is a POST to its route, with the body and an Idempotency-Key, and returns the compact response', async () => {
    const { api, calls } = harness((call) => {
      if (call.url.includes('/spaces/')) return json(200, { id: S1 });
      if (call.url.includes('/folders/')) return json(200, { id: F1, spaceId: S2, parentFolderId: null });
      if (call.url.includes('/lists/')) return json(200, { id: L1, spaceId: S1, folderId: F2 });
      return json(200, { id: D1, ref: 'DOC-1', location: { kind: 'list', id: L1 } });
    });

    expect(await reorderSpace(api, WS, S1, { beforeSpaceId: S2, afterSpaceId: null })).toEqual({ id: S1 });
    expect(await moveFolder(api, WS, F1, { spaceId: S2, parentFolderId: null, beforeFolderId: null, afterFolderId: null })).toEqual({ id: F1, spaceId: S2, parentFolderId: null });
    expect(await moveList(api, WS, L1, { spaceId: S1, folderId: F2, beforeListId: null, afterListId: null })).toEqual({ id: L1, spaceId: S1, folderId: F2 });
    expect(await moveDoc(api, WS, 'DOC-1', { location: { kind: 'list', id: L1 }, beforeDocId: null, afterDocId: null })).toEqual({ id: D1, ref: 'DOC-1', location: { kind: 'list', id: L1 } });
    expect(calls.map((call) => [call.method, call.url, call.key])).toEqual([
      ['POST', url('spaces', S1, 'reorder'), 'key-1'],
      ['POST', url('folders', F1, 'move'), 'key-2'],
      ['POST', url('lists', L1, 'move'), 'key-3'],
      ['POST', url('docs', 'DOC-1', 'move'), 'key-4'],
    ]);
  });
});

describe('[web-api:move-structure] hierarchyWithMoved: the node in its new place, at any level', () => {
  it('[web-api:move-structure] a space between the spaces, a folder with its subtree into another space, a list into a subfolder and a doc into a list', () => {
    const spaces = hierarchyWithMoved(HIERARCHY, move({ kind: 'space', id: S2, afterId: S1 }));
    expect(spaces.spaces.map((space) => space.name)).toEqual(['Journal', 'Personal']);

    const folder = hierarchyWithMoved(HIERARCHY, move({ kind: 'folder', id: F1, parent: { kind: 'space', id: S2 } }));
    expect(names(folder)[1]?.folders).toEqual([['Home', ['Kitchen'], [['Renovation', []], ['Shopping', ['DOC-3']]]]]);
    expect(names(folder)[0]?.folders).toEqual([['Trips', [], []]]);

    const intoSub = hierarchyWithMoved(HIERARCHY, move({ kind: 'list', id: L3, parent: { kind: 'folder', id: SUB } }));
    expect(intoSub.spaces[0]?.folders[0]?.folders[0]?.lists.map((item) => item.name)).toEqual(['Loose']);
    expect(intoSub.spaces[0]?.lists).toEqual([]);

    const doc = hierarchyWithMoved(HIERARCHY, move({ kind: 'doc', id: 'doc-2', parent: { kind: 'list', id: L2 }, afterId: 'DOC-3' }));
    expect(names(doc)[0]?.docs).toEqual(['DOC-1']);
    expect(names(doc)[0]?.folders[0]).toEqual(['Home', ['Kitchen'], [['Renovation', []], ['Shopping', ['DOC-2', 'DOC-3']]]]);
  });

  it('[web-api:move-structure] next to the neighbors: after `before`, else before `after`, else at the end; a doc into a folder and a list among the lists of a space', () => {
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'list', id: L2, parent: { kind: 'folder', id: F1 }, afterId: L1 })).spaces[0]?.folders[0]?.lists.map((item) => item.name)).toEqual(['Shopping', 'Renovation']);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'folder', id: F1 }, beforeId: L2 })).spaces[0]?.folders[0]?.lists.map((item) => item.name)).toEqual(['Shopping', 'Renovation']);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'space', id: S1 }, beforeId: 'vanished', afterId: 'also' })).spaces[0]?.lists.map((item) => item.name)).toEqual(['Loose', 'Renovation']);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'doc', id: 'DOC-1', parent: { kind: 'folder', id: F2 } })).spaces[0]?.folders[1]?.docs.map((doc) => doc.ref)).toEqual(['DOC-1']);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'folder', id: F2, parent: { kind: 'space', id: S1 }, afterId: F1 })).spaces[0]?.folders.map((folder) => folder.name)).toEqual(['Trips', 'Home']);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'folder', id: SUB, parent: { kind: 'folder', id: F2 } })).spaces[0]?.folders.map((folder) => folder.folders.map((child) => child.name))).toEqual([[], ['Kitchen']]);
    expect(hierarchyWithMoved(HIERARCHY, move({ kind: 'doc', id: 'DOC-1', parent: { kind: 'space', id: S2 } })).spaces[1]?.docs.map((doc) => doc.ref)).toEqual(['DOC-1']);
  });

  it('[web-api:move-structure] a node or a destination outside the tree leaves the hierarchy as it is', () => {
    for (const request of [
      move({ kind: 'space', id: 'vanished' }),
      move({ kind: 'folder', id: 'vanished', parent: { kind: 'space', id: S2 } }),
      move({ kind: 'list', id: 'vanished', parent: { kind: 'space', id: S2 } }),
      move({ kind: 'doc', id: 'DOC-99', parent: { kind: 'space', id: S2 } }),
      move({ kind: 'list', id: L1, parent: { kind: 'folder', id: 'vanished' } }),
      move({ kind: 'list', id: L1 }),
    ]) {
      expect(hierarchyWithMoved(HIERARCHY, request)).toBe(HIERARCHY);
    }
  });
});

describe('[web-api:move-structure] the place, the undo plan, the destination name and the current policy', () => {
  it('[web-api:move-structure] the place of each kind, and null outside the tree', () => {
    expect(treePlaceOf(HIERARCHY, { kind: 'space', id: S2 })).toEqual({ spaceId: S2, parent: null, siblings: [S1, S2] });
    expect(treePlaceOf(HIERARCHY, { kind: 'folder', id: SUB })).toEqual({ spaceId: S1, parent: { kind: 'folder', id: F1 }, siblings: [SUB] });
    expect(treePlaceOf(HIERARCHY, { kind: 'list', id: L2 })).toEqual({ spaceId: S1, parent: { kind: 'folder', id: F1 }, siblings: [L1, L2] });
    expect(treePlaceOf(HIERARCHY, { kind: 'doc', id: 'doc-3' })).toEqual({ spaceId: S1, parent: { kind: 'list', id: L2 }, siblings: ['DOC-3'] });
    expect(treePlaceOf(HIERARCHY, { kind: 'space', id: 'vanished' })).toBeNull();
    expect(treePlaceOf(HIERARCHY, { kind: 'list', id: 'vanished' })).toBeNull();
    expect(treePlaceOf(HIERARCHY, { kind: 'folder', id: 'vanished' })).toBeNull();
  });

  it('[web-api:move-structure] the undo goes back to the place and the neighbors before the write, crossing the policy back', () => {
    const forward = move({ kind: 'list', id: L1, parent: { kind: 'space', id: S2 }, policyChange: { fromLocalOnly: false, toLocalOnly: true } });
    expect(undoPlanOf(HIERARCHY, forward)).toEqual({ kind: 'list', id: L1, parent: { kind: 'folder', id: F1 }, beforeId: null, afterId: L2, policyChange: { fromLocalOnly: true, toLocalOnly: false } });
    expect(undoPlanOf(HIERARCHY, move({ kind: 'doc', id: 'doc-2', parent: { kind: 'list', id: L1 } }))).toEqual(move({ kind: 'doc', id: 'doc-2', parent: { kind: 'space', id: S1 }, beforeId: 'DOC-1' }));
    expect(undoPlanOf(HIERARCHY, move({ kind: 'list', id: 'vanished', parent: { kind: 'space', id: S2 } }))).toBeNull();
  });

  it('[web-api:move-structure] the destination name only when the place changes', () => {
    expect(destinationNameOf(HIERARCHY, move({ kind: 'list', id: L3, parent: { kind: 'folder', id: F2 } }))).toBe('Trips');
    expect(destinationNameOf(HIERARCHY, move({ kind: 'list', id: L2, parent: { kind: 'folder', id: F1 }, afterId: L1 }))).toBeNull();
    expect(destinationNameOf(HIERARCHY, move({ kind: 'space', id: S1, afterId: S2 }))).toBeNull();
    expect(destinationNameOf(HIERARCHY, move({ kind: 'list', id: L3, parent: { kind: 'folder', id: 'vanished' } }))).toBeNull();
    expect(destinationNameOf(HIERARCHY, move({ kind: 'list', id: 'vanished', parent: { kind: 'folder', id: F2 } }))).toBeNull();
    expect(destinationNameOf(HIERARCHY, move({ kind: 'space', id: S1, parent: { kind: 'space', id: S2 } }))).toBe('Journal');
  });

  it('[web-api:move-structure] the move with the policies the server has now; the same policy or the same space has none', () => {
    const request = move({ kind: 'list', id: L1, parent: { kind: 'space', id: S2 } });
    expect(withCurrentPolicy(HIERARCHY, request, new Set([S2])).policyChange).toEqual({ fromLocalOnly: false, toLocalOnly: true });
    expect(withCurrentPolicy(HIERARCHY, request, new Set([S1])).policyChange).toEqual({ fromLocalOnly: true, toLocalOnly: false });
    expect(withCurrentPolicy(HIERARCHY, { ...request, policyChange: { fromLocalOnly: false, toLocalOnly: true } }, new Set()).policyChange).toBeNull();
    expect(withCurrentPolicy(HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'space', id: S1 } }), new Set([S1])).policyChange).toBeNull();
    expect(withCurrentPolicy(HIERARCHY, move({ kind: 'space', id: S1 }), new Set([S1])).policyChange).toBeNull();
    expect(withCurrentPolicy(HIERARCHY, move({ kind: 'list', id: 'vanished', parent: { kind: 'space', id: S2 } }), new Set([S2])).policyChange).toBeNull();
    expect(withCurrentPolicy(HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'folder', id: 'vanished' } }), new Set([S2])).policyChange).toBeNull();
  });
});

describe('[web-api:move-structure] the request each move sends', () => {
  it('[web-api:move-structure] the folder and the list take the space of the destination folder; the doc, the ids of its neighbors; the policy goes as the contract writes it', async () => {
    const { api, calls } = harness((call) => {
      if (call.url.includes('/folders/')) return json(200, { id: SUB, spaceId: S1, parentFolderId: null });
      if (call.url.includes('/lists/')) return json(200, { id: L3, spaceId: S1, folderId: F1 });
      if (call.url.includes('/docs/')) return json(200, { id: D3, ref: 'DOC-3', location: { kind: 'space', id: S1 } });
      return json(200, { id: S2 });
    });
    const crossing = { fromLocalOnly: true, toLocalOnly: false };

    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'folder', id: SUB, parent: { kind: 'folder', id: F2 }, policyChange: crossing }));
    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'folder', id: SUB, parent: { kind: 'space', id: S2 } }));
    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'list', id: L3, parent: { kind: 'folder', id: F1 }, beforeId: L2 }));
    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'doc', id: 'DOC-3', parent: { kind: 'space', id: S1 }, beforeId: 'doc-1', afterId: 'DOC-2' }));
    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'doc', id: 'DOC-3', parent: { kind: 'space', id: S2 }, beforeId: 'DOC-99' }));
    await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'space', id: S2, afterId: S1 }));

    expect(calls.map((call) => [call.url, call.body])).toEqual([
      [url('folders', SUB, 'move'), { spaceId: S1, parentFolderId: F2, beforeFolderId: null, afterFolderId: null, aiPolicyChange: { from: 'local_only', to: 'allowed' } }],
      [url('folders', SUB, 'move'), { spaceId: S2, parentFolderId: null, beforeFolderId: null, afterFolderId: null, aiPolicyChange: null }],
      [url('lists', L3, 'move'), { spaceId: S1, folderId: F1, beforeListId: L2, afterListId: null, aiPolicyChange: null }],
      [url('docs', 'DOC-3', 'move'), { location: { kind: 'space', id: S1 }, beforeDocId: D1, afterDocId: D2, aiPolicyChange: null }],
      [url('docs', 'DOC-3', 'move'), { location: { kind: 'space', id: S2 }, beforeDocId: null, afterDocId: null, aiPolicyChange: null }],
      [url('spaces', S2, 'reorder'), { beforeSpaceId: null, afterSpaceId: S1 }],
    ]);
  });

  it('[web-api:move-structure] a destination outside the tree, a missing parent or a list as parent of a list send nothing', async () => {
    const { api, calls } = harness(() => json(200, {}));
    expect(await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'folder', id: 'vanished' } }))).toBe('no-destination');
    expect(await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'list', id: L1 }))).toBe('no-destination');
    expect(await sendStructureMove(api, WS, HIERARCHY, move({ kind: 'list', id: L1, parent: { kind: 'list', id: L2 } }))).toBe('no-destination');
    expect(calls).toEqual([]);
  });
});

describe('[web-api:move-structure] classifying the refusal', () => {
  const error = (init: ConstructorParameters<typeof ApiError>[0]) => new ApiError(init);

  it('[web-api:move-structure] the policy asks to confirm again; the three structure codes, not_found and order have their text; the rest is the generic failure', () => {
    expect(classifyMoveError(error({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }] }))).toEqual({ kind: 'reconfirm' });
    for (const code of ['folder_too_deep', 'folder_cycle', 'folder_outside_space'] as const) {
      expect(classifyMoveError(error({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['parentFolderId'], code }] }))).toEqual({ kind: 'refused', code });
    }
    expect(classifyMoveError(error({ kind: 'not-found', status: 404, traceId: TRACE }))).toEqual({ kind: 'refused', code: 'not_found' });
    expect(classifyMoveError(error({ kind: 'conflict', status: 409, traceId: TRACE, reason: 'order' }))).toEqual({ kind: 'refused', code: 'order' });
    expect(classifyMoveError(error({ kind: 'conflict', status: 409, traceId: TRACE, reason: 'idempotency' }))).toEqual({ kind: 'failed', traceId: TRACE });
    expect(classifyMoveError(error({ kind: 'validation', status: 422, traceId: TRACE, issues: [{ path: ['name'], code: 'too_big' }] }))).toEqual({ kind: 'failed', traceId: TRACE });
    expect(classifyMoveError(new Error('network'))).toEqual({ kind: 'failed', traceId: null });
  });
});

describe('[web-api:move-structure] the whole move', () => {
  it('[web-api:move-structure] the node moves in the cache before the answer, the toast says where it went, the undo goes back, and the keys of the move are reread', async () => {
    const answer = Promise.withResolvers<Response>();
    const { env, calls, cached, queryClient } = setup(() => answer.promise);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const result = moveStructure(env, move({ kind: 'list', id: L3, parent: { kind: 'folder', id: F2 } }));
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    expect(cached()?.spaces[0]?.folders[1]?.lists.map((item) => item.name)).toEqual(['Loose']);
    answer.resolve(json(200, { id: L3, spaceId: S1, folderId: F2 }));

    expect(await result).toEqual({
      ok: true,
      message: 'List moved to Trips',
      description: null,
      undo: move({ kind: 'list', id: L3, parent: { kind: 'space', id: S1 } }),
    });
    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(keysAffectedByContainerMove(WS));
  });

  it('[web-api:move-structure] a folder says the destination in the description; without the hierarchy in the cache it is read once', async () => {
    const { env, calls } = setup(
      (call) => (call.method === 'GET' ? json(200, HIERARCHY) : json(200, { id: F1, spaceId: S2, parentFolderId: null })),
      { cached: false },
    );
    expect(await moveStructure(env, move({ kind: 'folder', id: F1, parent: { kind: 'space', id: S2 } }))).toMatchObject({ ok: true, message: 'Folder moved', description: 'Journal' });
    expect(calls.map((call) => call.method)).toEqual(['GET', 'POST']);
  });

  it('[web-api:move-structure] a refusal puts the hierarchy back and gives its text; a destination outside the tree is not found without a request', async () => {
    const { env, cached } = setup(() => apiError(422, 'validation', { issues: [{ path: ['parentFolderId'], code: 'folder_cycle' }] }));
    expect(await moveStructure(env, move({ kind: 'folder', id: F1, parent: { kind: 'folder', id: SUB } }))).toEqual({ ok: false, reason: 'refused', message: moveRefusalText('folder_cycle') });
    expect(cached()).toEqual(HIERARCHY);

    const gone = setup(() => json(200, {}));
    expect(await moveStructure(gone.env, move({ kind: 'list', id: L1, parent: { kind: 'list', id: L2 } }))).toEqual({ ok: false, reason: 'refused', message: moveRefusalText('not_found') });
    expect(gone.calls).toEqual([]);
    expect(gone.cached()).toEqual(HIERARCHY);
  });

  it('[web-api:move-structure] the policy refusal rereads the policies and returns the move with the current change, to confirm again', async () => {
    const { env, readLocalOnly, cached } = setup(() => apiError(422, 'validation', { issues: [{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }] }), { localOnly: [S2] });
    const request = move({ kind: 'doc', id: 'DOC-1', parent: { kind: 'space', id: S2 } });

    expect(await moveStructure(env, request)).toEqual({ ok: false, reason: 'reconfirm', request: { ...request, policyChange: { fromLocalOnly: false, toLocalOnly: true } } });
    expect(readLocalOnly).toHaveBeenCalledOnce();
    expect(cached()).toEqual(HIERARCHY);
  });

  it('[web-api:move-structure] a failed reread of the policies says nothing moved, with the trace when there is one, and never rejects', async () => {
    const policyRefusal = () => apiError(422, 'validation', { issues: [{ path: ['aiPolicyChange'], code: 'ai_policy_change_unconfirmed' }] });
    const request = move({ kind: 'doc', id: 'DOC-1', parent: { kind: 'space', id: S2 } });

    const offline = setup(policyRefusal);
    offline.env.readLocalOnly = () => Promise.reject(new TypeError('Failed to fetch'));
    expect(await moveStructure(offline.env, request)).toEqual({ ok: false, reason: 'failed', message: moveFailureText(null) });
    expect(offline.cached()).toEqual(HIERARCHY);

    const traced = setup(policyRefusal);
    traced.env.readLocalOnly = () => Promise.reject(new ApiError({ kind: 'unavailable', status: 503, traceId: TRACE }));
    expect(await moveStructure(traced.env, request)).toEqual({ ok: false, reason: 'failed', message: moveFailureText(TRACE) });
  });

  it('[web-api:move-structure] the generic failure says nothing moved, with the trace; each attempt goes with a new key', async () => {
    const { env, calls } = setup(() => apiError(500, 'internal'));
    const request = move({ kind: 'space', id: S2, afterId: S1 });
    expect(await moveStructure(env, request)).toEqual({ ok: false, reason: 'failed', message: moveFailureText(TRACE) });
    const before = calls.length;
    await moveStructure(env, request);
    expect(new Set(calls.map((call) => call.key)).size).toBeGreaterThan(1);
    expect(calls.length).toBeGreaterThan(before);
  });

  it('[web-api:move-structure] the moves of a workspace go out one after the other, even when the first fails', async () => {
    const first = Promise.withResolvers<Response>();
    let calls = 0;
    const { env } = setup(() => {
      calls += 1;
      return calls === 1 ? first.promise : json(200, { id: S1 });
    });
    const a = moveStructure(env, move({ kind: 'space', id: S2, afterId: S1 }));
    const b = moveStructure(env, move({ kind: 'space', id: S1, beforeId: S2 }));
    await vi.waitFor(() => {
      expect(calls).toBe(1);
    });
    first.resolve(apiError(409, 'conflict', { reason: 'order' }));
    expect(await a).toEqual({ ok: false, reason: 'refused', message: moveRefusalText('order') });
    expect(await b).toMatchObject({ ok: true, message: 'Space reordered' });
    expect(calls).toBe(2);

    const queue = createStructureMoveQueue();
    expect(await queue.run('other', () => Promise.resolve(1))).toBe(1);
    await expect(queue.run('other', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await queue.run('other', () => Promise.resolve(2))).toBe(2);
  });
});

describe('[web-api:move-structure] the keys and the texts', () => {
  it('[web-api:move-structure] each kind rereads its keys (D10)', () => {
    expect(keysAffectedBySpaceReorder(WS)).toEqual([queryKeys.hierarchy(WS), queryKeys.aiPolicies(WS)]);
    expect(keysAffectedByContainerMove(WS)).toEqual([queryKeys.hierarchy(WS), trashKeys.all(WS), archivedKeys.all(WS), archivedDocKeys.all(WS)]);
    expect(keysAffectedByDocMove(WS)).toEqual([queryKeys.hierarchy(WS), queryKeys.docs(WS), queryKeys.searches(WS)]);
    expect(STRUCTURE_MOVE_INVALIDATIONS).toEqual({ space: keysAffectedBySpaceReorder, folder: keysAffectedByContainerMove, list: keysAffectedByContainerMove, doc: keysAffectedByDocMove });
  });

  it('[web-api:move-structure] the toasts, the undo label and the refusals', () => {
    expect([moveToastText('space', null), moveToastText('folder', 'Personal'), moveToastText('folder', null), moveToastText('list', 'Personal'), moveToastText('list', null), moveToastText('doc', 'Home'), moveToastText('doc', null)]).toEqual([
      'Space reordered',
      'Folder moved',
      'Folder reordered',
      'List moved to Personal',
      'List reordered',
      'Doc moved to Home',
      'Doc reordered',
    ]);
    expect([MOVE_UNDO_LABEL, MOVE_UNDONE_TEXT, MOVE_FAILED_TITLE]).toEqual(['Undo', 'Move undone', 'Couldn\'t move']);
    expect(moveRefusalText('folder_too_deep')).toBe('The destination goes past the limit of 4 folder levels.');
    expect(moveRefusalText('ai_policy_change_unconfirmed')).toBe('The AI policy of one of the spaces changed. Confirm again to move.');
    expect(moveFailureText(null)).toBe('Nothing was moved. Try again.');
    expect(moveFailureText(TRACE)).toBe(`Nothing was moved. Try again. Trace ID: ${TRACE}`);
  });
});
