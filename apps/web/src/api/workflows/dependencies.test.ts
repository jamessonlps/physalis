import { it, expect, describe } from 'vitest';
import { LINK_CANDIDATES_QUERY_MAX, LinkedTask, TaskOutput, HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchLinkCandidates, LINK_CANDIDATES_PAGE_SIZE } from '../endpoints/dependencies';
import { hierarchyIndex } from '../mappers/hierarchy';
import { dependencyFailureOf } from '../presenters/dependencies';
import { dependencyKeys, keysAffectedByLinkWrite } from '../query-keys/dependency';
import { keysAffectedByTaskWrite, queryKeys } from '../query-keys/index';
import { LINK_CANDIDATES_DEBOUNCE_MS, linkCandidates, applyDependencyChange } from './dependencies';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9d1f4a3b-1f1e-4c1a-9a2b-111111111111';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const OTHER_LIST = '00000000-0000-4000-8000-0000000000c2';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DONE = '00000000-0000-4000-8000-0000000000d2';
const OTHER_TODO = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const TASK = '00000000-0000-4000-8000-000000000101';
const TASK_2 = '00000000-0000-4000-8000-000000000102';
const TASK_3 = '00000000-0000-4000-8000-000000000103';
const LINK_1 = '00000000-0000-4000-8000-000000000e01';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Home',
          folders: [],
          lists: [
            {
              id: OTHER_LIST,
              name: 'Renovation',
              openCount: 1,
              statuses: [{ id: OTHER_TODO, name: 'Plan ahead', color: 'gray', group: 'not_started', isDefault: true }],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [
        {
          id: LIST,
          name: 'Tasks',
          openCount: 1,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});
const INDEX = hierarchyIndex(HIERARCHY);

const linked = (id: string, ref: string, title: string, listId = LIST, statusId = TODO, statusGroup = 'not_started') => ({ id, ref, title, listId, statusId, statusGroup });
const A = linked(TASK_2, 'TASK-2', 'Buy paint');
const B = linked(TASK_3, 'TASK-10', 'Sand the wall', OTHER_LIST, OTHER_TODO);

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
    maxWriteAttempts: 1,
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
const refusal = (code: string) => apiError(422, 'validation', { issues: [{ path: ['otherTaskId'], code }] });
const LINKS_URL = `/api/workspaces/${WS}/tasks/${TASK}/links`;

describe('[web-api:dependencies] links between tasks in the adapter', () => {

  it('[web-api:link-candidates-search] the search is trimmed before going to the server, cut at the route’s limit, and does not go when the text is empty', async () => {
    const { api, calls } = recordingClient(json(200, { items: [] }), json(200, { items: [] }), json(200, { items: [] }), json(200, { items: [] }));

    await fetchLinkCandidates(api, WS, 'TASK-7', '  painting  ');
    await fetchLinkCandidates(api, WS, 'TASK-7', '   ');
    await fetchLinkCandidates(api, WS, 'TASK-7', 'a'.repeat(LINK_CANDIDATES_QUERY_MAX + 30));
    await fetchLinkCandidates(api, WS, 'TASK-7', `${'b'.repeat(LINK_CANDIDATES_QUERY_MAX - 1)}  cut off`);

    const base = `/api/workspaces/${WS}/tasks/TASK-7/link-candidates`;
    expect(calls.map((call) => call.url)).toEqual([
      `${base}?q=painting&limit=100`,
      `${base}?limit=100`,
      `${base}?q=${'a'.repeat(LINK_CANDIDATES_QUERY_MAX)}&limit=100`,
      `${base}?q=${'b'.repeat(LINK_CANDIDATES_QUERY_MAX - 1)}&limit=100`,
    ]);
    expect(LINK_CANDIDATES_PAGE_SIZE).toBe(100);
    expect(LINK_CANDIDATES_DEBOUNCE_MS).toBe(250);
  });

  it('[web-api:link-candidates-search] the candidates stay in the server’s order (most recent first, TASK-10 before TASK-2), without the task itself', () => {
    const items = LinkedTask.array().parse([B, linked(TASK, 'TASK-7', 'Paint the living room'), A, linked('00000000-0000-4000-8000-000000000105', 'TASK-9', 'Grout')]);

    const targets = linkCandidates(items, INDEX, 'TASK-7');

    expect(targets.map((target) => target.ref)).toEqual(['TASK-10', 'TASK-2', 'TASK-9']);
    expect(targets[0]).toMatchObject({ ref: 'TASK-10', title: 'Sand the wall', location: 'Personal › Home › Renovation' });
    expect(targets[0]?.status.name).toBe('Plan ahead');
    expect(linkCandidates([], INDEX, 'TASK-7')).toEqual([]);
  });

  it('[web-api:link-candidates-search] the candidates’ key changes with the trimmed text, and space around it does not change the query', () => {
    const base = dependencyKeys.candidates(WS, 'TASK-7', '');

    expect(dependencyKeys.candidates(WS, 'TASK-7', 'paint')).not.toEqual(base);
    expect(dependencyKeys.candidates(WS, 'TASK-7', '  paint ')).toEqual(dependencyKeys.candidates(WS, 'TASK-7', 'paint'));
    expect(dependencyKeys.candidates(WS, 'TASK-7', '   ')).toEqual(base);
  });

  it('[web-api:dependencies] linkCandidates without the task itself and with no candidate returns an empty list', () => {
    expect(linkCandidates(LinkedTask.array().parse([linked(TASK, 'TASK-7', 'Paint the living room')]), INDEX, 'TASK-7')).toEqual([]);
  });

  it('[web-api:dependencies] creating resolves the ref to an id and makes the POST with the API’s relation; removing makes the DELETE; both return ok', async () => {
    const created = { id: LINK_1, relation: 'blocked_by', task: A };
    const { api, calls } = recordingClient(json(200, task({ id: TASK_2, ref: 'TASK-2' })), json(201, created), json(200, { id: LINK_1 }));

    expect(await applyDependencyChange(api, WS, TASK, { kind: 'add', link: 'blocked-by', ref: 'TASK-2' })).toBe('ok');
    expect(await applyDependencyChange(api, WS, TASK, { kind: 'remove', id: LINK_1 })).toBe('ok');

    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([
      ['GET', `/api/workspaces/${WS}/tasks/TASK-2`, undefined],
      ['POST', LINKS_URL, { relation: 'blocked_by', otherTaskId: TASK_2 }],
      ['DELETE', `${LINKS_URL}/${LINK_1}`, undefined],
    ]);
    expect(calls[1]?.key).toMatch(/^key-/);
    expect(calls[2]?.key).toMatch(/^key-/);
  });

  it('[web-api:dependencies] the screen’s three relations become the API’s', async () => {
    const replies = () => [json(200, task({ id: TASK_2, ref: 'TASK-2' })), json(201, { id: LINK_1, relation: 'related', task: A })];
    const bodies: unknown[] = [];
    for (const link of ['blocked-by', 'blocks', 'related'] as const) {
      const { api, calls } = recordingClient(...replies());
      await applyDependencyChange(api, WS, TASK, { kind: 'add', link, ref: 'TASK-2' });
      bodies.push(calls[1]?.body);
    }
    expect(bodies).toEqual([
      { relation: 'blocked_by', otherTaskId: TASK_2 },
      { relation: 'blocks', otherTaskId: TASK_2 },
      { relation: 'related', otherTaskId: TASK_2 },
    ]);
  });

  it('[web-api:dependencies] applyDependencyChange gives invalid, cycle, missing and failed according to the refusal', async () => {
    const add = async (...replies: Response[]) => applyDependencyChange(recordingClient(...replies).api, WS, TASK, { kind: 'add', link: 'blocks', ref: 'TASK-2' });
    const found = () => json(200, task({ id: TASK_2, ref: 'TASK-2' }));

    for (const code of ['self_link', 'already_linked', 'opposite_link', 'links_limit']) expect(await add(found(), refusal(code)), code).toBe('invalid');
    expect(await add(found(), refusal('would_cycle'))).toBe('cycle');
    expect(await add(found(), apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] }))).toBe('missing');
    expect(await add(found(), apiError(404, 'not_found', { resource: 'task' }))).toBe('missing');
    expect(await add(apiError(404, 'not_found', { resource: 'task' }))).toBe('missing');
    expect(await add(json(200, task({ id: TASK_2, ref: 'TASK-2', archivedAt: '2026-11-09T09:00:00.000Z' })))).toBe('missing');
    expect(await add(found(), refusal('other_thing'))).toBe('failed');
    expect(await add(found(), apiError(500, 'internal'))).toBe('failed');
    expect(await add(found(), apiError(403, 'forbidden'))).toBe('failed');
    expect(await add(apiError(500, 'internal'))).toBe('failed');
    expect(await applyDependencyChange(recordingClient(apiError(404, 'not_found', { resource: 'link' })).api, WS, TASK, { kind: 'remove', id: LINK_1 })).toBe('missing');
    expect(await applyDependencyChange(recordingClient(apiError(422, 'validation', { issues: [{ path: ['taskId'], code: 'task_archived' }] })).api, WS, TASK, { kind: 'remove', id: LINK_1 })).toBe('missing');
    expect(dependencyFailureOf(new Error('network'))).toBe('failed');
  });

  it('[web-api:dependencies] the keys change with the workspace and the task, and every write re-reads the task queries (which include the links and the candidates)', () => {
    expect(dependencyKeys.task(WS, 'TASK-7')).not.toEqual(dependencyKeys.task(OTHER_WS, 'TASK-7'));
    expect(dependencyKeys.task(WS, 'TASK-7')).not.toEqual(dependencyKeys.task(WS, 'TASK-8'));
    expect(dependencyKeys.candidates(WS, 'TASK-7', '')).not.toEqual(dependencyKeys.candidates(WS, 'TASK-8', ''));
    expect(dependencyKeys.task(WS, 'TASK-7')).not.toEqual(dependencyKeys.candidates(WS, 'TASK-7', ''));
    expect(keysAffectedByLinkWrite(WS)).toEqual(keysAffectedByTaskWrite(WS));
    const prefix = queryKeys.tasks(WS);
    for (const key of [dependencyKeys.task(WS, 'TASK-7'), dependencyKeys.candidates(WS, 'TASK-7', '')]) expect(key.slice(0, prefix.length)).toEqual([...prefix]);
    expect(keysAffectedByLinkWrite(WS)).toContainEqual(queryKeys.tasks(WS));
    expect(keysAffectedByLinkWrite(WS)).toContainEqual(queryKeys.myWorkAll(WS));
    expect(keysAffectedByLinkWrite(WS)).toContainEqual(queryKeys.searches(WS));
    expect(keysAffectedByLinkWrite(WS)).toContainEqual(queryKeys.lists(WS));
  });
});
