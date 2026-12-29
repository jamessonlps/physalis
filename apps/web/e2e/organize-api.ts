import { expect, type Locator, type Page, type Response } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { requireEnv, taskPanel } from './helpers.ts';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface Api {
  readonly page: Page;
  readonly workspaceId: string;
  readonly spaceId: string;
}

export interface ApiResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface ListStatuses {
  readonly todo: string;
  readonly active: string;
  readonly done: string;
}

export interface ApiList {
  readonly id: string;
  readonly name: string;
  readonly statuses: ListStatuses;
}

export interface ApiTask {
  readonly id: string;
  readonly ref: string;
  readonly revision: number;
  readonly title: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function at(body: unknown, path: readonly (string | number)[]): unknown {
  let current: unknown = body;
  for (const key of path) {
    if (Array.isArray(current)) current = typeof key === 'number' ? current[key] : undefined;
    else current = isRecord(current) ? current[String(key)] : undefined;
  }
  return current;
}

export function textAt(body: unknown, ...path: (string | number)[]): string {
  const value = at(body, path);
  if (typeof value !== 'string') throw new Error(`the response does not carry the text ${path.join('.')}`);
  return value;
}

export function numberAt(body: unknown, ...path: (string | number)[]): number {
  const value = at(body, path);
  if (typeof value !== 'number') throw new Error(`the response does not carry the number ${path.join('.')}`);
  return value;
}

export function listAt(body: unknown, ...path: (string | number)[]): unknown[] {
  const value = at(body, path);
  if (!Array.isArray(value)) throw new Error(`the response does not carry the list ${path.join('.')}`);
  return value;
}

export async function openApi(page: Page): Promise<Api> {
  const me: unknown = await (await page.request.get('/api/me')).json();
  const workspaceId = textAt(me, 'workspaces', 0, 'id');
  const hierarchy: unknown = await (await page.request.get(`/api/workspaces/${workspaceId}/hierarchy`)).json();
  const spaces = listAt(hierarchy, 'spaces');
  const product = spaces.find((space) => at(space, ['name']) === 'Product') ?? spaces[0];
  return { page, workspaceId, spaceId: textAt(product, 'id') };
}

export async function send(api: Api, method: Method, path: string, data?: unknown, headers: Record<string, string> = {}): Promise<ApiResponse> {
  const response = await api.page.request.fetch(`/api/workspaces/${api.workspaceId}${path}`, {
    method,
    ...(data === undefined ? {} : { data }),
    headers: { 'Idempotency-Key': randomUUID(), Origin: requireEnv('E2E_BASE_URL'), ...headers },
  });
  const text = await response.text();
  const body: unknown = text === '' ? null : JSON.parse(text);
  return { status: response.status(), body };
}

export async function call(api: Api, method: Method, path: string, data?: unknown): Promise<unknown> {
  const response = await send(api, method, path, data);
  expect(response.status, `${method} ${path}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return response.body;
}

export async function createListApi(api: Api, name: string): Promise<ApiList> {
  const created = await call(api, 'POST', '/lists', { spaceId: api.spaceId, name });
  const id = textAt(created, 'id');
  const hierarchy = await call(api, 'GET', '/hierarchy');
  for (const space of listAt(hierarchy, 'spaces')) {
    const lists = [...listAt(space, 'lists'), ...listAt(space, 'folders').flatMap((folder) => listAt(folder, 'lists'))];
    const list = lists.find((item) => at(item, ['id']) === id);
    if (list === undefined) continue;
    const statuses = listAt(list, 'statuses');
    const byGroup = (group: string): string => {
      const status = statuses.find((item) => at(item, ['group']) === group);
      return textAt(status, 'id');
    };
    return { id, name, statuses: { todo: byGroup('not_started'), active: byGroup('active'), done: byGroup('closed') } };
  }
  throw new Error('the created list is not in the hierarchy');
}

export async function createTaskApi(api: Api, listId: string, title: string, extra: Record<string, unknown> = {}): Promise<ApiTask> {
  const created = await call(api, 'POST', '/tasks', { listId, title, ...extra });
  return { id: textAt(created, 'id'), ref: textAt(created, 'ref'), revision: numberAt(created, 'revision'), title };
}

export async function createManyTasks(api: Api, listId: string, prefix: string, count: number, block = 8): Promise<ApiTask[]> {
  const tasks: ApiTask[] = [];
  for (let start = 1; start <= count; start += block) {
    const end = Math.min(start + block - 1, count);
    const created = await Promise.all(
      Array.from({ length: end - start + 1 }, (_, index) => createTaskApi(api, listId, `${prefix} ${String(start + index).padStart(3, '0')}`)),
    );
    tasks.push(...created);
  }
  return tasks;
}

export async function readTask(api: Api, refOrId: string): Promise<ApiTask & { readonly statusId: string; readonly listId: string; readonly parentTaskId: string | null; readonly archivedAt: string | null }> {
  const body = await call(api, 'GET', `/tasks/${refOrId}`);
  const parent = at(body, ['parentTaskId']);
  const archived = at(body, ['archivedAt']);
  return {
    id: textAt(body, 'id'),
    ref: textAt(body, 'ref'),
    revision: numberAt(body, 'revision'),
    title: textAt(body, 'title'),
    statusId: textAt(body, 'statusId'),
    listId: textAt(body, 'listId'),
    parentTaskId: typeof parent === 'string' ? parent : null,
    archivedAt: typeof archived === 'string' ? archived : null,
  };
}

export async function updateTaskApi(api: Api, taskId: string, expectedRevision: number, changes: Record<string, unknown>): Promise<number> {
  const body = await call(api, 'PATCH', `/tasks/${taskId}`, { taskId, expectedRevision, changes });
  return numberAt(body, 'revision');
}

export async function archiveTasksApi(api: Api, tasks: readonly { readonly id: string; readonly revision: number }[]): Promise<void> {
  for (let start = 0; start < tasks.length; start += 100) {
    const block = tasks.slice(start, start + 100).map((task) => ({ taskId: task.id, expectedRevision: task.revision }));
    await call(api, 'POST', '/tasks/archive', { tasks: block });
  }
}

export async function restoreTasksApi(api: Api, taskIds: readonly string[]): Promise<void> {
  await call(api, 'POST', '/tasks/restore', { taskIds });
}

export async function linkTasksApi(api: Api, task: string, relation: 'blocked_by' | 'blocks' | 'related', otherTaskId: string): Promise<void> {
  await call(api, 'POST', `/tasks/${task}/links`, { relation, otherTaskId });
}

export async function archivedTotal(api: Api): Promise<number> {
  return numberAt(await call(api, 'GET', '/archived-tasks?limit=1'), 'total');
}

export function taskRow(page: Page, title: string): Locator {
  return page.locator('[data-slot="task-row"]').filter({ has: page.getByRole('button', { name: title, exact: true }) });
}

export async function openTaskPanel(page: Page, listId: string, task: { readonly ref: string; readonly title: string }): Promise<Locator> {
  await page.goto(`/lists/${listId}?task=${task.ref}`);
  const panel = taskPanel(page);
  await expect(panel.getByRole('heading', { name: task.title, level: 2 })).toBeVisible();
  return panel;
}

export async function panelAction(page: Page, name: string): Promise<void> {
  await taskPanel(page).getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name }).click();
}

export function postResponse(page: Page, suffix: string): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith(suffix));
}

export function requestBody(response: Response): unknown {
  const body: unknown = response.request().postDataJSON();
  return body;
}

export function toastButton(page: Page, name: string): Locator {
  return page.getByRole('button', { name, exact: true });
}

export async function chooseDestination(page: Page, listName: string): Promise<void> {
  await page.getByRole('combobox', { name: /^Destination list/ }).click();
  await page.getByPlaceholder('Search spaces, folders, or lists').fill(listName);
  await page.getByRole('option', { name: new RegExp(listName) }).click();
  await expect(page.getByPlaceholder('Search spaces, folders, or lists')).toHaveCount(0);
}

export function getResponse(page: Page, suffix: string, params: Record<string, string> = {}): Promise<Response> {
  return page.waitForResponse((response) => {
    if (response.request().method() !== 'GET') return false;
    const url = new URL(response.url());
    return url.pathname.endsWith(suffix) && Object.entries(params).every(([key, value]) => url.searchParams.get(key) === value);
  });
}

export function toastWith(page: Page, title: string, description?: string): Locator {
  const byTitle = page.locator('[data-sonner-toast]').filter({ hasText: title });
  return description === undefined ? byTitle.first() : byTitle.filter({ hasText: description }).first();
}

export function visibleText(scope: Locator, text: string): Locator {
  return scope.getByText(text, { exact: true }).filter({ visible: true }).first();
}
