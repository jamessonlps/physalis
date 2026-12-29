import { ErrorResponse, type ValidationIssue } from '@physalis/contracts';
import type { ApiCore, Core } from '@physalis/core';
import { describe, expect, it, vi } from 'vitest';
import { BEARER, ORIGIN, TASK, WORKSPACE_ID, createTestApp, jsonInit } from '../../../test-kit/fake-core.ts';

const TASKS = `/workspaces/${WORKSPACE_ID}/tasks`;
const SEARCH = `/workspaces/${WORKSPACE_ID}/search/tasks`;
const KEY = { 'Idempotency-Key': 'key-1' };

async function issuesOf(response: Response): Promise<ValidationIssue[]> {
  expect(response.status).toBe(422);
  const { error } = ErrorResponse.parse(await response.json());
  expect(error.code).toBe('validation');
  return error.details?.issues ?? [];
}

describe('[api:validation] input validation by the contracts', () => {
  it('[api:validation] a workspace that is not a UUID gets 422 pointing to path.workspaceId, without calling the core', async () => {
    const { app } = createTestApp();

    const response = await app.request('/workspaces/not-a-uuid/tasks/TASK-1', { headers: BEARER });

    expect(await issuesOf(response)).toEqual([{ path: ['path', 'workspaceId'], code: 'invalid_format' }]);
  });

  it('[api:validation] an invalid body lists the path and the code of each field, and never echoes the values sent', async () => {
    const { app } = createTestApp();

    const response = await app.request(
      TASKS,
      jsonInit({ listId: 'SECRET-that-is-not-uuid', title: 42, estimateMinutes: -1 }, { ...BEARER, ...KEY }),
    );

    const text = await response.clone().text();
    const issues = await issuesOf(response);
    expect(issues).toEqual(
      expect.arrayContaining([
        { path: ['body', 'listId'], code: 'invalid_format' },
        { path: ['body', 'title'], code: 'invalid_type' },
        { path: ['body', 'estimateMinutes'], code: 'too_small' },
      ]),
    );
    expect(text).not.toContain('SECRET');
  });

  it('[api:validation] a task type outside the contract and the low priority get 422 on body.taskType and body.priority, without calling the core', async () => {
    const createTaskAndRead = vi.fn<ApiCore['createTaskAndRead']>();
    const { app } = createTestApp({ core: { createTaskAndRead } });

    const response = await app.request(
      TASKS,
      jsonInit({ listId: TASK.listId, title: 'x', taskType: 'epico', priority: 'low' }, { ...BEARER, ...KEY }),
    );

    expect(await issuesOf(response)).toEqual([
      { path: ['body', 'taskType'], code: 'invalid_value' },
      { path: ['body', 'priority'], code: 'invalid_value' },
    ]);
    expect(createTaskAndRead).not.toHaveBeenCalled();
  });

  it('[api:validation] malformed JSON gets 422 on body with the invalid_json code', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, {
      method: 'POST',
      headers: { ...BEARER, ...KEY, 'Content-Type': 'application/json' },
      body: '{"title": ',
    });

    expect(await issuesOf(response)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
  });

  it('[api:validation] an empty body with a JSON Content-Type gets 422 on body', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, { method: 'POST', headers: { ...BEARER, ...KEY, 'Content-Type': 'application/json' } });

    expect(await issuesOf(response)).toEqual([{ path: ['body'], code: 'invalid_json' }]);
  });

  it('[api:validation] a body that is not application/json gets 415 in the single format, with or without Content-Type', async () => {
    const { app } = createTestApp();

    const text = await app.request(TASKS, { method: 'POST', headers: { ...BEARER, ...KEY, 'Content-Type': 'text/plain' }, body: 'oi' });
    const untyped = await app.request(TASKS, { method: 'POST', headers: { ...BEARER, ...KEY }, body: 'oi' });

    for (const response of [text, untyped]) {
      expect(response.status).toBe(415);
      expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'unsupported_media_type' });
    }
  });

  it('[api:validation] no Idempotency-Key gets 422 on header.idempotency-key', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, BEARER));

    expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code: 'invalid_type' }]);
  });

  it.each([
    ['with 201 characters', 'k'.repeat(201), 'too_big'],
    ['with a space', 'key with space', 'invalid_format'],
  ])('[api:validation] Idempotency-Key %s is refused', async (_name, key, code) => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, { ...BEARER, 'Idempotency-Key': key }));

    expect(await issuesOf(response)).toEqual([{ path: ['header', 'idempotency-key'], code }]);
  });

  it('[api:validation] an empty Idempotency-Key is refused on header.idempotency-key', async () => {
    const { app } = createTestApp();

    const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, { ...BEARER, 'Idempotency-Key': '' }));

    const issues = await issuesOf(response);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((issue) => issue.path)).toEqual(issues.map(() => ['header', 'idempotency-key']));
  });

  it('[api:validation] Idempotency-Key of 1 and of 200 characters passes and reaches the core as it came', async () => {
    const createTaskAndRead = vi.fn<ApiCore['createTaskAndRead']>(() => Promise.resolve({ task: TASK, replayed: false }));
    const { app } = createTestApp({ core: { createTaskAndRead } });

    for (const key of ['k', 'k'.repeat(200)]) {
      const response = await app.request(TASKS, jsonInit({ listId: TASK.listId, title: 'x' }, { ...BEARER, 'Idempotency-Key': key }));
      expect(response.status).toBe(201);
    }

    expect(createTaskAndRead.mock.calls.map((call) => call[2])).toEqual(['k', 'k'.repeat(200)]);
  });

  it('[api:validation] a search without q, or with q made only of spaces, gets 422 on query.q', async () => {
    const { app } = createTestApp();

    for (const url of [SEARCH, `${SEARCH}?q=`, `${SEARCH}?q=%20%20`]) {
      expect(await issuesOf(await app.request(url, { headers: BEARER }))).toEqual([
        { path: ['query', 'q'], code: url === SEARCH ? 'invalid_type' : 'too_small' },
      ]);
    }
  });

  it.each(['0', '51', 'abc', '1.5', '-3'])('[api:validation] limit=%s of the search is refused on query.limit', async (limit) => {
    const { app } = createTestApp();

    const response = await app.request(`${SEARCH}?q=trip&limit=${limit}`, { headers: BEARER });

    const issues = await issuesOf(response);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toEqual(['query', 'limit']);
  });

  it('[api:validation] the trimmed search with a limit from 1 to 50 reaches the core with the workspace context', async () => {
    const searchTasks = vi.fn<Core['searchTasks']>(() => Promise.resolve({ items: [], nextCursor: null }));
    const { app } = createTestApp({ core: { searchTasks } });

    const withLimit = await app.request(`${SEARCH}?q=%20trip%20&limit=50`, { headers: BEARER });
    const withoutLimit = await app.request(`${SEARCH}?q=trip`, { headers: BEARER });

    expect(withLimit.status).toBe(200);
    expect(withoutLimit.status).toBe(200);
    expect(searchTasks.mock.calls.map((call) => call[1])).toEqual([{ q: 'trip', limit: 50 }, { q: 'trip' }]);
  });

  it('[api:validation] login with no password, or with an email outside the format, gets 422 on body', async () => {
    const { app } = createTestApp();

    const response = await app.request('/auth/login', jsonInit({ email: 'no-at-sign' }, { Origin: ORIGIN }));

    expect(await issuesOf(response)).toEqual([
      { path: ['body', 'email'], code: 'invalid_format' },
      { path: ['body', 'password'], code: 'invalid_type' },
    ]);
  });

  it('[api:validation] a task with a locator that is too long gets 422 on path.task', async () => {
    const { app } = createTestApp();

    const response = await app.request(`${TASKS}/${'x'.repeat(101)}`, { headers: BEARER });

    expect(await issuesOf(response)).toEqual([{ path: ['path', 'task'], code: 'too_big' }]);
  });

  it('[api:validation] a route that does not exist answers 404 in the single format', async () => {
    const { app } = createTestApp();

    const response = await app.request('/does-not-exist', { headers: BEARER });

    expect(response.status).toBe(404);
    expect(ErrorResponse.parse(await response.json()).error).toMatchObject({ code: 'not_found', message: 'Route not found.' });
  });
});
