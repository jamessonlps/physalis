import { it, expect, describe } from 'vitest';
import { ListSubtasksOutput, SEARCH_QUERY_MAX_LENGTH, TaskOutput, TaskSummary, HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { PARENT_CANDIDATES_PAGE_SIZE } from '../endpoints/organize';
import { hierarchyIndex } from '../mappers/hierarchy';
import { fetchMoveSubjects, fetchParentCandidatesPage, PARENT_CANDIDATES_DEBOUNCE_MS } from './organize';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACE = id(1);
const SOURCE = id(10);
const DESTINATION = id(11);
const NO_DEFAULTS = id(12);
const TODO = id(20);
const DOING = id(21);
const REVIEW = id(22);
const DONE = id(23);
const DEST_TODO = id(30);
const DEST_REVIEW = id(31);
const DEST_DOING = id(32);
const DEST_DONE = id(33);
const LOOSE = id(40);

const status = (statusId: string, name: string, group: string, isDefault: boolean) => ({ id: statusId, name, color: 'gray', group, isDefault });

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Home',
      folders: [],
      lists: [
        {
          id: SOURCE,
          name: 'Renovation',
          openCount: 2,
          statuses: [
            status(TODO, 'To do', 'not_started', true),
            status(DOING, 'Doing', 'active', true),
            status(REVIEW, 'Review', 'active', false),
            status(DONE, 'Done', 'closed', true),
          ],
          docs: [],
        },
        {
          id: DESTINATION,
          name: 'Moving',
          openCount: 0,
          statuses: [
            status(DEST_TODO, 'Pending', 'not_started', true),
            status(DEST_REVIEW, 'In review', 'active', false),
            status(DEST_DOING, 'Underway', 'active', true),
            status(DEST_DONE, 'Done', 'closed', true),
          ],
          docs: [],
        },
        { id: NO_DEFAULTS, name: 'No default', openCount: 0, statuses: [status(LOOSE, 'Released', 'active', false)], docs: [] },
      ],
      docs: [],
    },
  ],
});
const INDEX = hierarchyIndex(HIERARCHY);

function task(n: number, overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: id(100 + n),
    workspaceId: WS,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    descriptionMd: '',
    listId: SOURCE,
    parentTaskId: null,
    statusId: TODO,
    taskType: 'task',
    priority: null,
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: n,
    authorActorId: id(2),
    updatedByActorId: id(2),
    createdAt: '2026-11-06T12:00:00.000Z',
    updatedAt: '2026-11-06T12:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function summary(n: number, overrides: Record<string, unknown> = {}) {
  return TaskSummary.parse({
    id: id(100 + n),
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    listId: SOURCE,
    parentTaskId: null,
    statusId: DOING,
    statusGroup: 'active',
    priority: null,
    taskType: 'task',
    startDate: null,
    dueDate: null,
    assigneeActorId: null,
    estimateMinutes: null,
    position: `a${String(n)}`,
    revision: 1,
    updatedByActorId: null,
    updatedAt: '2026-11-06T12:00:00.000Z',
    subtasks: { total: 0, closed: 0 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

interface Seen {
  url: string;
  method: string;
  key: string | null;
  body: unknown;
}

function scripted(...responses: Response[]) {
  const seen: Seen[] = [];
  const api = createApiClient({
    wait: () => Promise.resolve(),
    maxWriteAttempts: 1,
    fetch: (input, init) => {
      const body = init?.body;
      seen.push({
        url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        method: init?.method ?? 'GET',
        key: new Headers(init?.headers).get('Idempotency-Key'),
        body: typeof body === 'string' ? JSON.parse(body) : undefined,
      });
      const next = responses.shift();
      return next === undefined ? Promise.reject(new Error('no response')) : Promise.resolve(next);
    },
  });
  return { api, seen };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apiError = (status: number, code: string, details?: unknown) =>
  json({ error: { code, message: 'refused', traceId: TRACE, ...(details === undefined ? {} : { details }) } }, status);

describe('[web-api:organize] the move subjects and the parent candidates', () => {

  it('[web-api:organize] fetchMoveSubjects reads each task and its subtasks; the one that no longer exists is left out', async () => {
    const { api, seen } = scripted(json(task(1)), json(ListSubtasksOutput.parse({ items: [summary(2)] })), apiError(404, 'not_found', { resource: 'task' }));

    const selection = await fetchMoveSubjects(api, WS, [id(101), id(199)], INDEX);

    expect(selection.subjects.map((subject) => [subject.ref, subject.subtasks.length])).toEqual([['TASK-1', 1]]);
    expect(seen.map((call) => call.url)).toEqual([
      `/api/workspaces/${WS}/tasks/${id(101)}`,
      `/api/workspaces/${WS}/tasks/${id(101)}/subtasks`,
      `/api/workspaces/${WS}/tasks/${id(199)}`,
    ]);
  });
});

describe('[web-api:parent-candidates-search] the candidates read from the server, one page at a time', () => {
  const page = (items: unknown[], nextCursor: string | null) => json({ items, nextCursor, total: items.length });
  const me = { id: id(101), ref: 'TASK-1', listId: SOURCE };

  it('[web-api:parent-candidates-search] [web-api:parent-candidates] asks for the task list with 50 per page and no search, returns the candidates in the API order without the task itself, marks the ones that are already subtasks, and brings the cursor', async () => {
    const { api, seen } = scripted(page([summary(3, { position: 'a3' }), summary(1, { position: 'a1' }), summary(2, { position: 'a2', parentTaskId: id(103) })], 'c2'));

    const result = await fetchParentCandidatesPage(api, WS, me, INDEX, { q: '', cursor: null });

    expect(result.items.map((candidate) => [candidate.ref, candidate.blockedReason])).toEqual([
      ['TASK-3', null],
      ['TASK-2', 'Already a subtask of TASK-3.'],
    ]);
    expect(result.nextCursor).toBe('c2');
    expect(PARENT_CANDIDATES_PAGE_SIZE).toBe(50);
    expect(PARENT_CANDIDATES_DEBOUNCE_MS).toBe(250);
    expect(seen.map((call) => call.url)).toEqual([`/api/workspaces/${WS}/lists/${SOURCE}/tasks?sort=manual&showClosed=true&limit=50`]);
  });

  it('[web-api:parent-candidates-search] the search is trimmed before going to the server, the previous page’s cursor goes along, and the last page has no cursor', async () => {
    const { api, seen } = scripted(page([summary(4)], null));

    const result = await fetchParentCandidatesPage(api, WS, me, INDEX, { q: '  search  ', cursor: 'c2' });

    expect(result).toMatchObject({ nextCursor: null });
    expect(seen.map((call) => call.url)).toEqual([`/api/workspaces/${WS}/lists/${SOURCE}/tasks?sort=manual&showClosed=true&q=search&limit=50&cursor=c2`]);
  });

  it('[web-api:parent-candidates-search] a search of only spaces does not go to the server, and long text is cut at the API limit', async () => {
    const long = 'a'.repeat(SEARCH_QUERY_MAX_LENGTH + 40);
    const { api, seen } = scripted(page([], null), page([], null));

    await fetchParentCandidatesPage(api, WS, me, INDEX, { q: '   ', cursor: null });
    await fetchParentCandidatesPage(api, WS, me, INDEX, { q: long, cursor: null });

    expect(seen[0]?.url).not.toContain('q=');
    expect(seen[1]?.url).toContain(`q=${'a'.repeat(SEARCH_QUERY_MAX_LENGTH)}&`);
  });

  it('[web-api:parent-candidates-search] a list without tasks has no candidates, and an API failure rises instead of becoming an empty list', async () => {
    expect(await fetchParentCandidatesPage(scripted(page([], null)).api, WS, me, INDEX, { q: '', cursor: null })).toEqual({ items: [], nextCursor: null });
    await expect(fetchParentCandidatesPage(scripted(apiError(500, 'internal')).api, WS, me, INDEX, { q: '', cursor: null })).rejects.toMatchObject({ kind: 'unavailable' });
  });
});
