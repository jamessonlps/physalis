import { BackupError } from '@physalis/backup';
import {
  CreateTaskResponse,
  HierarchyOutput,
  ListTaskActivityOutput,
  ListTasksOutput,
  MeResponse,
  SearchTasksPage,
  TaskOutput,
  TASK_REF_PREFIX,
  type HierarchyFolder,
  type HierarchyList,
} from '@physalis/contracts';
import type { z } from 'zod';
import { deterministicSample, MAX_TASKS_OPENED } from './sample.ts';

export const ACTIVITY_SAMPLE = 20;
export const SEARCH_CANDIDATES = 3;
export const SEARCH_MAX_PAGES = 20;
export const SEARCH_WORD_MIN_LENGTH = 3;
export const PROBE_TASK_TITLE = 'Restore drill probe task';
const CREATE_TASK_OPERATION = 'create_task';
const PAGE_LIMIT = 100;
const SEARCH_PAGE_LIMIT = 50;

export interface ProbeTarget {
  readonly workspaceId: string;
  readonly ref: string;
}

export interface ProbePorts {
  readonly baseUrl: string;
  fetch(url: string, init: RequestInit): Promise<Response>;
  readonly signal: AbortSignal;
  newIdempotencyKey(): string;
}

export interface ProbeInput {
  readonly tokens: readonly string[];
  readonly tasks: readonly ProbeTarget[];
}

export interface ProbeResult {
  readonly users: number;
  readonly workspaces: number;
  readonly lists: number;
  readonly tasksListed: number;
  readonly tasksTotal: number;
  readonly tasksOpened: number;
  readonly activityChecked: number;
  readonly searchChecked: number;
  readonly taskCreated: number;
}

interface ListedTask {
  readonly workspaceId: string;
  readonly listId: string;
  readonly id: string;
  readonly title: string;
}

interface Request {
  readonly token: string;
  readonly path: string;
  readonly method?: 'GET' | 'POST';
  readonly body?: unknown;
  readonly idempotencyKey?: string;
}

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function call<Schema extends z.ZodType>(ports: ProbePorts, request: Request, schema: Schema): Promise<z.output<Schema>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${request.token}`, Accept: 'application/json' };
  const init: RequestInit = { method: request.method ?? 'GET', headers, signal: ports.signal };
  if (request.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(request.body);
  }
  if (request.idempotencyKey !== undefined) headers['Idempotency-Key'] = request.idempotencyKey;
  let response: Response;
  try {
    response = await ports.fetch(`${ports.baseUrl}${request.path}`, init);
  } catch {
    ports.signal.throwIfAborted();
    throw new BackupError('task_read_failed', 'the temporary API did not respond');
  }
  if (!response.ok) throw new BackupError('task_read_failed', `HTTP ${String(response.status)}`);
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) throw new BackupError('task_read_failed', 'the response is outside the contract');
  return parsed.data;
}

function workspacePath(workspaceId: string, rest: string): string {
  return `/workspaces/${encodeURIComponent(workspaceId)}${rest}`;
}

function listsOfFolder(folder: HierarchyFolder): HierarchyList[] {
  return [...folder.lists, ...folder.folders.flatMap(listsOfFolder)];
}

function listsOf(hierarchy: HierarchyOutput): HierarchyList[] {
  return hierarchy.spaces.flatMap((space) => [...space.lists, ...space.folders.flatMap(listsOfFolder)]);
}

async function listAllTasks(ports: ProbePorts, token: string, workspaceId: string, listId: string): Promise<ListedTask[]> {
  const listed: ListedTask[] = [];
  let cursor: string | null = null;
  let total: number;
  do {
    const query = new URLSearchParams({ showClosed: 'true', limit: String(PAGE_LIMIT) });
    if (cursor !== null) query.set('cursor', cursor);
    const page = await call(ports, { token, path: workspacePath(workspaceId, `/lists/${encodeURIComponent(listId)}/tasks?${query.toString()}`) }, ListTasksOutput);
    total = page.total;
    listed.push(...page.items.map((task) => ({ workspaceId, listId, id: task.id, title: task.title })));
    cursor = page.nextCursor;
    if (listed.length > total) throw new BackupError('task_read_failed', 'the list returned more tasks than the total');
  } while (cursor !== null);
  if (listed.length !== total) throw new BackupError('task_read_failed', 'the list returned fewer tasks than the total');
  return listed;
}

export function searchTermOf(title: string): string | null {
  let best: string | null = null;
  for (const word of title.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (word.length >= SEARCH_WORD_MIN_LENGTH && (best === null || word.length > best.length)) best = word;
  }
  return best;
}

async function searchFinds(ports: ProbePorts, token: string, task: ListedTask, term: string): Promise<boolean> {
  let cursor: string | null = null;
  for (let page = 0; page < SEARCH_MAX_PAGES; page += 1) {
    const query = new URLSearchParams({ q: term, list: task.listId, limit: String(SEARCH_PAGE_LIMIT) });
    if (cursor !== null) query.set('cursor', cursor);
    const result = await call(ports, { token, path: workspacePath(task.workspaceId, `/search/tasks?${query.toString()}`) }, SearchTasksPage);
    if (result.items.some((item) => item.id === task.id)) return true;
    cursor = result.nextCursor;
    if (cursor === null) return false;
  }
  return false;
}

async function checkSearch(ports: ProbePorts, tokenOf: ReadonlyMap<string, string>, listed: readonly ListedTask[]): Promise<number> {
  const candidates = listed.flatMap((task) => {
    const term = searchTermOf(task.title);
    return term === null ? [] : [{ task, term }];
  });
  const tried = candidates.slice(0, SEARCH_CANDIDATES);
  for (const { task, term } of tried) {
    if (await searchFinds(ports, tokenFor(tokenOf, task.workspaceId), task, term)) return 1;
  }
  if (tried.length > 0) throw new BackupError('search_miss');
  return 0;
}

function tokenFor(tokenOf: ReadonlyMap<string, string>, workspaceId: string): string {
  const token = tokenOf.get(workspaceId);
  if (token === undefined) throw new BackupError('task_read_failed', 'workspace without a member');
  return token;
}

function refNumber(ref: string): number {
  return Number(ref.slice(TASK_REF_PREFIX.length + 1));
}

async function checkCreation(ports: ProbePorts, tokenOf: ReadonlyMap<string, string>, first: { readonly workspaceId: string; readonly listId: string } | undefined, tasks: readonly ProbeTarget[]): Promise<number> {
  if (first === undefined) return 0;
  const token = tokenFor(tokenOf, first.workspaceId);
  const create: Request = { token, path: workspacePath(first.workspaceId, '/tasks'), method: 'POST', body: { listId: first.listId, title: PROBE_TASK_TITLE }, idempotencyKey: ports.newIdempotencyKey() };
  const created = await call(ports, create, CreateTaskResponse);
  const replayed = await call(ports, create, CreateTaskResponse);
  const reread = await call(ports, { token, path: workspacePath(first.workspaceId, `/tasks/${encodeURIComponent(created.ref)}`) }, TaskOutput);
  const history = await call(ports, { token, path: workspacePath(first.workspaceId, `/tasks/${encodeURIComponent(created.ref)}/activity?limit=${String(PAGE_LIMIT)}`) }, ListTaskActivityOutput);
  const highestRestored = Math.max(0, ...tasks.filter((task) => task.workspaceId === first.workspaceId).map((task) => refNumber(task.ref)));
  const sound =
    replayed.id === created.id &&
    reread.id === created.id &&
    reread.title === PROBE_TASK_TITLE &&
    UUID_V7.test(created.id) &&
    refNumber(created.ref) > highestRestored &&
    history.items.some((entry) => entry.operation === CREATE_TASK_OPERATION);
  if (!sound) throw new BackupError('task_read_failed', 'the created task does not match');
  return 1;
}

export async function probeRestoredApi(ports: ProbePorts, input: ProbeInput): Promise<ProbeResult> {
  const tokenOf = new Map<string, string>();
  for (const token of input.tokens) {
    const me = await call(ports, { token, path: '/me' }, MeResponse);
    for (const workspace of me.workspaces) if (!tokenOf.has(workspace.id)) tokenOf.set(workspace.id, token);
  }

  const lists: { readonly workspaceId: string; readonly listId: string }[] = [];
  const listed: ListedTask[] = [];
  for (const [workspaceId, token] of tokenOf) {
    const hierarchy = await call(ports, { token, path: workspacePath(workspaceId, '/hierarchy') }, HierarchyOutput);
    for (const list of listsOf(hierarchy)) {
      lists.push({ workspaceId, listId: list.id });
      listed.push(...(await listAllTasks(ports, token, workspaceId, list.id)));
    }
  }

  const opened: ProbeTarget[] = [];
  const unarchived: ProbeTarget[] = [];
  for (const target of deterministicSample(input.tasks, MAX_TASKS_OPENED)) {
    const task = await call(ports, { token: tokenFor(tokenOf, target.workspaceId), path: workspacePath(target.workspaceId, `/tasks/${encodeURIComponent(target.ref)}`) }, TaskOutput);
    if (task.ref !== target.ref || task.workspaceId !== target.workspaceId) throw new BackupError('task_read_failed', 'the opened task is not the requested one');
    opened.push(target);
    if (task.archivedAt === null) unarchived.push(target);
  }

  const withHistory = deterministicSample(unarchived, ACTIVITY_SAMPLE);
  for (const target of withHistory) {
    const path = workspacePath(target.workspaceId, `/tasks/${encodeURIComponent(target.ref)}/activity?limit=${String(PAGE_LIMIT)}`);
    await call(ports, { token: tokenFor(tokenOf, target.workspaceId), path }, ListTaskActivityOutput);
  }

  const searchChecked = await checkSearch(ports, tokenOf, listed);
  const taskCreated = await checkCreation(ports, tokenOf, lists[0], input.tasks);
  return {
    users: input.tokens.length,
    workspaces: tokenOf.size,
    lists: lists.length,
    tasksListed: listed.length,
    tasksTotal: input.tasks.length,
    tasksOpened: opened.length,
    activityChecked: withHistory.length,
    searchChecked,
    taskCreated,
  };
}
