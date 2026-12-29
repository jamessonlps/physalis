import { expect, type APIRequestContext, type APIResponse, type Locator, type Page, type Response } from '@playwright/test';
import { randomUUID } from 'node:crypto';

import { requireEnv } from './helpers.ts';

export const TIME_ZONE = 'America/Sao_Paulo';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function valueAt(body: unknown, ...path: string[]): unknown {
  let current: unknown = body;
  for (const key of path) {
    if (Array.isArray(current)) current = current[Number(key)];
    else current = isRecord(current) ? current[key] : undefined;
  }
  return current;
}

export function idOf(body: unknown, ...path: string[]): string {
  const current = valueAt(body, ...path);
  if (typeof current !== 'string') throw new Error(`the response does not carry ${path.join('.')}`);
  return current;
}

export function numberAt(body: unknown, ...path: string[]): number {
  const current = valueAt(body, ...path);
  if (typeof current !== 'number') throw new Error(`the response does not carry the number ${path.join('.')}`);
  return current;
}

export function listAt(body: unknown, ...path: string[]): unknown[] {
  const current = valueAt(body, ...path);
  if (!Array.isArray(current)) throw new Error(`the response does not carry the list ${path.join('.')}`);
  return current;
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

type Requester = Page | APIRequestContext;

function requestOf(who: Requester): APIRequestContext {
  return 'request' in who ? who.request : who;
}

export async function rawCall(who: Requester, method: Method, path: string, data?: unknown): Promise<APIResponse> {
  return requestOf(who).fetch(`/api${path}`, {
    method,
    ...(data === undefined ? {} : { data }),
    headers: { 'Idempotency-Key': randomUUID(), Origin: requireEnv('E2E_BASE_URL') },
  });
}

export async function call(who: Requester, method: Method, path: string, data?: unknown): Promise<unknown> {
  const response = await rawCall(who, method, path, data);
  expect(response.status(), `${method} ${path}`).toBeLessThan(300);
  const text = await response.text();
  return text === '' ? null : JSON.parse(text);
}

export async function workspaceOf(page: Page): Promise<string> {
  return idOf(await call(page, 'GET', '/me'), 'workspaces', '0', 'id');
}

export interface MadeList {
  spaceId: string;
  listId: string;
  name: string;
}

export async function makeList(page: Page, workspaceId: string, prefix: string): Promise<MadeList> {
  const spaceName = uniqueLabel(`Space ${prefix}`);
  const name = uniqueLabel(`List ${prefix}`);
  const spaceId = idOf(await call(page, 'POST', `/workspaces/${workspaceId}/spaces`, { name: spaceName }), 'id');
  const listId = idOf(await call(page, 'POST', `/workspaces/${workspaceId}/lists`, { spaceId, name }), 'id');
  return { spaceId, listId, name };
}

export function uniqueLabel(prefix: string): string {
  return `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export interface TaskSpec {
  title: string;
  priority?: 'urgent' | 'high' | 'normal' | null;
  dueDate?: string | null;
  statusId?: string;
}

export interface MadeTask {
  id: string;
  ref: string;
  title: string;
  revision: number;
}

export async function makeTask(page: Page, workspaceId: string, listId: string, spec: TaskSpec): Promise<MadeTask> {
  const body = await call(page, 'POST', `/workspaces/${workspaceId}/tasks`, { listId, ...spec });
  return { id: idOf(body, 'id'), ref: idOf(body, 'ref'), title: spec.title, revision: numberAt(body, 'revision') };
}

export async function makeTasks(page: Page, workspaceId: string, listId: string, specs: readonly TaskSpec[], batch = 8): Promise<MadeTask[]> {
  const made: MadeTask[] = [];
  for (let start = 0; start < specs.length; start += batch) {
    const slice = specs.slice(start, start + batch);
    made.push(...(await Promise.all(slice.map((spec) => makeTask(page, workspaceId, listId, spec)))));
  }
  return made;
}

export async function makeTag(page: Page, workspaceId: string, name: string): Promise<string> {
  return idOf(await call(page, 'POST', `/workspaces/${workspaceId}/tags`, { name, color: 'blue' }), 'id');
}

export async function setTaskTags(page: Page, workspaceId: string, task: MadeTask, tagIds: readonly string[]): Promise<void> {
  await call(page, 'PUT', `/workspaces/${workspaceId}/tasks/${task.id}/tags`, { tagIds });
}

export type FieldKind = 'text' | 'number' | 'date' | 'dropdown';

export interface MadeField {
  id: string;
  name: string;
  optionIds: Record<string, string>;
}

export async function makeField(
  page: Page,
  workspaceId: string,
  name: string,
  type: FieldKind,
  listIds: readonly string[],
  options: readonly string[] = [],
): Promise<MadeField> {
  const body = await call(page, 'POST', `/workspaces/${workspaceId}/fields`, {
    name,
    type,
    options: options.map((label) => ({ label, color: 'blue' })),
    listIds,
  });
  const optionIds: Record<string, string> = {};
  for (const option of listAt(body, 'options')) optionIds[idOf(option, 'label')] = idOf(option, 'id');
  return { id: idOf(body, 'id'), name, optionIds };
}

export async function setFieldValue(page: Page, workspaceId: string, task: MadeTask, fieldId: string, value: string | number | null): Promise<void> {
  await call(page, 'PATCH', `/workspaces/${workspaceId}/tasks/${task.id}/fields`, { changes: [{ fieldId, value }] });
}

export function optionId(field: MadeField, label: string): string {
  const id = field.optionIds[label];
  if (id === undefined) throw new Error(`the field ${field.name} has no option ${label}`);
  return id;
}

export type LinkRelation = 'blocks' | 'blocked_by' | 'related';

export async function linkTasks(page: Page, workspaceId: string, from: MadeTask, relation: LinkRelation, to: MadeTask): Promise<void> {
  await call(page, 'POST', `/workspaces/${workspaceId}/tasks/${from.id}/links`, { relation, otherTaskId: to.id });
}

export async function addReminderAt(page: Page, workspaceId: string, task: MadeTask, at: Date): Promise<string> {
  return idOf(await call(page, 'POST', `/workspaces/${workspaceId}/tasks/${task.id}/reminders`, { kind: 'at', at: at.toISOString() }), 'id');
}

export interface ViewOptionsBody {
  version: 1;
  sort: 'manual' | 'due' | 'priority';
  groupBy: string;
  columns: string[];
  priorities: string[];
  types: string[];
  showClosed: boolean;
  tagIds: string[];
  cardFieldIds: string[];
  query: string;
  filter: unknown;
}

export function viewOptions(patch: Partial<ViewOptionsBody> = {}): ViewOptionsBody {
  return {
    version: 1,
    sort: 'manual',
    groupBy: 'status',
    columns: ['priority', 'due', 'estimate', 'type', 'tags', 'updated-by'],
    priorities: [],
    types: [],
    showClosed: true,
    tagIds: [],
    cardFieldIds: [],
    query: '',
    filter: null,
    ...patch,
  };
}

export async function makeView(
  page: Page,
  workspaceId: string,
  listId: string,
  kind: 'list' | 'board',
  name: string,
  patch: Partial<ViewOptionsBody> = {},
): Promise<{ id: string; revision: number }> {
  const body = await call(page, 'POST', `/workspaces/${workspaceId}/lists/${listId}/views`, { kind, name, options: viewOptions(patch) });
  return { id: idOf(body, 'id'), revision: numberAt(body, 'revision') };
}

export async function viewsOf(page: Page, workspaceId: string, listId: string): Promise<unknown[]> {
  return listAt(await call(page, 'GET', `/workspaces/${workspaceId}/lists/${listId}/views`), 'items');
}

export async function workingAccountPassword(request: APIRequestContext): Promise<string> {
  const email = requireEnv('E2E_ACCOUNT_EMAIL');
  const original = requireEnv('E2E_ACCOUNT_PASSWORD');
  for (const password of [original, `${original}-changed`]) {
    const response = await request.post('/api/auth/login', { data: { email, password }, headers: { Origin: requireEnv('E2E_BASE_URL') } });
    if (response.status() === 200) return password;
  }
  throw new Error('none of the throwaway account passwords logs in');
}

export async function signInAccount(page: Page, request: APIRequestContext): Promise<void> {
  const password = await workingAccountPassword(request);
  await page.goto('/sign-in');
  await page.getByLabel('Email', { exact: true }).fill(requireEnv('E2E_ACCOUNT_EMAIL'));
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export function isoDateIn(instant: Date, timeZone: string = TIME_ZONE): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

export function todayIso(timeZone: string = TIME_ZONE): string {
  return isoDateIn(new Date(), timeZone);
}

function parts(iso: string): { year: number; month: number; day: number } {
  const [year, month, day] = iso.split('-').map(Number);
  if (year === undefined || month === undefined || day === undefined) throw new Error(`invalid date: ${iso}`);
  return { year, month, day };
}

function fromUtc(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDaysIso(iso: string, days: number): string {
  const { year, month, day } = parts(iso);
  return fromUtc(new Date(Date.UTC(year, month - 1, day + days, 12)));
}

export function weekdayOf(iso: string): number {
  const { year, month, day } = parts(iso);
  return new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
}

export function nextMondayIso(today: string): string {
  const days = (8 - weekdayOf(today)) % 7 || 7;
  return addDaysIso(today, days);
}

export function firstWeekdayFrom(from: string, weekday: number): string {
  const diff = (weekday - weekdayOf(from) + 7) % 7;
  return addDaysIso(from, diff);
}

export function dayOfMonthAfter(iso: string, months: number, day: number): string {
  const { year, month } = parts(iso);
  return fromUtc(new Date(Date.UTC(year, month - 1 + months, day, 12)));
}

export function formatDate(iso: string): string {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export async function refocus(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('visibilitychange'));
  });
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function groupRegion(page: Page, name: string): Locator {
  return page.getByRole('region', { name: new RegExp(`^(?:\\p{L}+ )?${escapeRegExp(name)}( \\d+)?$`, 'u') });
}

export function taskRows(scope: Page | Locator): Locator {
  return scope.locator('[data-slot="task-row"]');
}

export function rowOf(page: Page, title: string): Locator {
  return taskRows(page).filter({ has: page.getByRole('button', { name: title, exact: true }) });
}

export function cardOf(page: Page, title: string): Locator {
  return page.locator('[data-slot="board-card"]').filter({ hasText: title });
}

export function panelProperty(panel: Locator, label: string): Locator {
  return panel.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd').getByRole('button');
}

export function viewTabs(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Views', exact: true });
}

export function unsavedBar(page: Page): Locator {
  return page.locator('[data-slot="unsaved-view-bar"]');
}

export async function dragWithMouse(page: Page, source: Locator, target: Locator, targetY: 'center' | 'top' = 'center'): Promise<void> {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (from === null || to === null) throw new Error('the drag source or target is not visible');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2 + 10, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, targetY === 'center' ? to.y + to.height / 2 : to.y + 4, { steps: 15 });
  await page.mouse.up();
}

export function taskPatch(page: Page): Promise<Response> {
  return page.waitForResponse((response) => response.request().method() === 'PATCH' && /\/tasks\/[^/]+$/.test(response.url()));
}
