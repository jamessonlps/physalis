import { ErrorResponse, FILTER_JSON_MAX, ListTasksOutput, type FilterGroup, type ValidationIssue } from '@physalis/contracts';
import type { Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { ACTOR_ID, BEARER, SUMMARY, TASK, WORKSPACE_ID, createTestApp } from '../../../test-kit/fake-core.ts';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';

const LIST_TASKS = `/workspaces/${WORKSPACE_ID}/lists/${TASK.listId}/tasks`;
const PAGE = { items: [SUMMARY], nextCursor: null, total: 1 };

const FILTER: FilterGroup = {
  kind: 'group',
  id: 'root',
  combinator: 'and',
  children: [
    { kind: 'condition', id: 'a', field: 'priority', operator: 'in', value: ['urgent', 'none'] },
    {
      kind: 'group',
      id: 'b',
      combinator: 'or',
      children: [
        { kind: 'condition', id: 'c', field: 'due', operator: 'overdue', value: null },
        { kind: 'condition', id: 'd', field: 'title', operator: 'contains', value: 'report & action' },
      ],
    },
  ],
};

function listApp() {
  const listTasks = vi.fn<Core['listTasks']>(() => Promise.resolve(PAGE));
  return { ...createTestApp({ core: { listTasks } }), listTasks };
}

const query = (filter: string, extra = '') => `${LIST_TASKS}?filter=${encodeURIComponent(filter)}${extra}`;

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:filter-in-list] the advanced filter and today on the list', () => {
  it('[api:filter-in-list] filter (JSON) and today reach the core, together with the other filters', async () => {
    const { app, listTasks } = listApp();

    const response = await app.request(query(JSON.stringify(FILTER), `&today=2026-11-18&priority=high&showClosed=true`), { headers: BEARER });

    expect(response.status).toBe(200);
    expect(ListTasksOutput.parse(await response.json())).toEqual(PAGE);
    const ctx = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID, traceId: response.headers.get('X-Trace-Id') };
    expect(listTasks).toHaveBeenCalledWith(ctx, { listId: TASK.listId, today: '2026-11-18', filters: { priorities: ['high'], showClosed: true, filter: FILTER } });
  });

  it('[api:filter-in-list] without filter and without today the core receives the usual request; today alone passes', async () => {
    const { app, listTasks } = listApp();

    await app.request(LIST_TASKS, { headers: BEARER });
    await app.request(`${LIST_TASKS}?today=2026-11-18`, { headers: BEARER });

    expect(listTasks.mock.calls.map((call) => call[1])).toEqual([
      { listId: TASK.listId, filters: {} },
      { listId: TASK.listId, today: '2026-11-18', filters: {} },
    ]);
  });

  it('[api:filter-in-list] unreadable JSON returns 422 filter invalid_json, without calling the core', async () => {
    const { app, listTasks } = listApp();

    for (const broken of ['{"kind":', 'is not json', '']) {
      const issues = await issuesOf(await app.request(query(broken), { headers: BEARER }));
      expect(issues).toEqual([{ path: ['filter'], code: 'invalid_json' }]);
    }
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:filter-in-list] JSON that is not a filter of the contract returns 422 under filters.filter, with the path and the code, and never the value', async () => {
    const { app, listTasks } = listApp();
    const secret = 'Confidential Zephyrus';
    const bad = {
      ...FILTER,
      children: [{ kind: 'condition', id: 'a', field: 'title', operator: 'starts-with', value: secret }, { kind: 'group', id: 'b', combinator: 'xor', children: [] }],
    };

    const issues = await issuesOf(await app.request(query(JSON.stringify(bad)), { headers: BEARER }));
    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) expect(issue.path.slice(0, 2)).toEqual(['filters', 'filter']);
    expect(JSON.stringify(issues)).not.toContain('Zephyrus');
    expect((await issuesOf(await app.request(query('null'), { headers: BEARER }))).map((issue) => issue.path)).toEqual([['filters', 'filter']]);
    expect((await issuesOf(await app.request(query('{"a":1}'), { headers: BEARER }))).every((issue) => issue.path[0] === 'filters')).toBe(true);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:filter-in-list] filter above FILTER_JSON_MAX, repeated, or with today outside the format returns 422, without calling the core', async () => {
    const { app, listTasks } = listApp();
    const long = JSON.stringify({ ...FILTER, id: 'x'.repeat(FILTER_JSON_MAX) });

    expect((await issuesOf(await app.request(query(long), { headers: BEARER }))).map((issue) => issue.path)).toEqual([['query', 'filter']]);
    const once = encodeURIComponent(JSON.stringify(FILTER));
    expect((await issuesOf(await app.request(`${LIST_TASKS}?filter=${once}&filter=${once}`, { headers: BEARER }))).map((issue) => issue.path)).toEqual([['query', 'filter']]);
    expect((await issuesOf(await app.request(`${LIST_TASKS}?today=18/11/2026`, { headers: BEARER }))).map((issue) => issue.path)).toEqual([['query', 'today']]);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it('[api:filter-in-list] the OpenAPI documents filter and today on the list, and the recursive filter as a component in the views', () => {
    const document = createOpenApiDocument();
    const operation = document.paths?.['/workspaces/{workspaceId}/lists/{listId}/tasks']?.get;
    const parameter = (name: string) => (operation?.parameters ?? []).find((candidate) => 'name' in candidate && candidate.name === name);

    const filter = parameter('filter');
    const today = parameter('today');
    expect(filter).toMatchObject({ in: 'query', required: false });
    expect(JSON.stringify(filter)).toContain(`${String(FILTER_JSON_MAX)} characters`);
    expect(JSON.stringify(filter)).toContain('invalid_json');
    expect(today).toMatchObject({ in: 'query', required: false });
    expect(JSON.stringify(today)).toContain('overdue');
    const schemas = document.components?.schemas ?? {};
    expect(Object.keys(schemas)).toEqual(expect.arrayContaining(['FilterGroup', 'FilterNode', 'FilterCondition']));
    expect(JSON.stringify(schemas['FilterNode'])).toContain('#/components/schemas/FilterGroup');
    expect(JSON.stringify(schemas['FilterGroup'])).toContain('#/components/schemas/FilterNode');
    expect(JSON.stringify(schemas['ViewOptions'])).toContain('#/components/schemas/FilterGroup');
  });
});
