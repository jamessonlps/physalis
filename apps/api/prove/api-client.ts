import { ListTasksOutput, MeResponse, SearchTasksPage, SESSION_TOKEN_PATTERN, TaskOutput, type TaskPriority } from '@physalis/contracts';
import { randomUUID } from 'node:crypto';
import { SESSION_COOKIE } from '../src/platform/deps.ts';
import { PROVE_ORIGIN, SEED_EMAIL } from './stack.ts';
import { ProveError } from './wait.ts';

export interface Timed {
  readonly status: number;
  readonly ms: number;
  readonly traceId: string | null;
}

export interface PoolTask {
  readonly id: string;
  readonly revision: number;
}

export interface Target {
  readonly workspaceId: string;
  readonly listId: string;
}

export class ApiClient {
  readonly #baseUrl: string;
  readonly #origin: string;
  #token: string | undefined;

  constructor(baseUrl: string, origin = PROVE_ORIGIN) {
    this.#baseUrl = baseUrl;
    this.#origin = origin;
  }

  async #send(path: string, init: RequestInit): Promise<{ response: Response; timed: Timed }> {
    const started = performance.now();
    const response = await fetch(`${this.#baseUrl}${path}`, { ...init, signal: AbortSignal.timeout(30_000) });
    const text = await response.text();
    const ms = performance.now() - started;
    return {
      response: new Response(text, { status: response.status, headers: response.headers }),
      timed: { status: response.status, ms, traceId: response.headers.get('X-Trace-Id') },
    };
  }

  #auth(): Record<string, string> {
    if (this.#token === undefined) throw new ProveError('login not done yet');
    return { Authorization: `Bearer ${this.#token}` };
  }

  async login(password: string): Promise<MeResponse> {
    const { response, timed } = await this.#send('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: this.#origin },
      body: JSON.stringify({ email: SEED_EMAIL, password }),
    });
    if (timed.status !== 200) throw new ProveError(`login should return 200, got ${String(timed.status)}`);
    const cookie = response.headers.getSetCookie().find((header) => header.startsWith(`${SESSION_COOKIE}=`));
    const token = cookie?.split(';')[0]?.slice(SESSION_COOKIE.length + 1) ?? '';
    if (!SESSION_TOKEN_PATTERN.test(token)) throw new ProveError('login did not set the session cookie');
    this.#token = token;
    return MeResponse.parse(await response.json());
  }

  async findTarget(workspaceId: string): Promise<Target> {
    const { response, timed } = await this.#send(`/workspaces/${workspaceId}/search/tasks?q=check`, { headers: this.#auth() });
    if (timed.status !== 200) throw new ProveError(`the seed search should return 200, got ${String(timed.status)}`);
    const hit = SearchTasksPage.parse(await response.json()).items[0];
    if (hit === undefined) throw new ProveError('the search found no seed tasks: was the seed written?');
    return { workspaceId, listId: hit.listId };
  }

  async createTask(target: Target, title: string): Promise<Timed & { readonly task: TaskOutput | undefined }> {
    const { response, timed } = await this.#send(`/workspaces/${target.workspaceId}/tasks`, {
      method: 'POST',
      headers: { ...this.#auth(), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ listId: target.listId, title }),
    });
    const task = timed.status === 201 ? TaskOutput.parse(await response.json()) : undefined;
    return { ...timed, task };
  }

  async searchTasks(workspaceId: string, q: string): Promise<Timed & { readonly hits: number }> {
    const { response, timed } = await this.#send(`/workspaces/${workspaceId}/search/tasks?q=${encodeURIComponent(q)}`, { headers: this.#auth() });
    const hits = timed.status === 200 ? SearchTasksPage.parse(await response.json()).items.length : 0;
    return { ...timed, hits };
  }

  async hierarchy(workspaceId: string): Promise<Timed> {
    return (await this.#send(`/workspaces/${workspaceId}/hierarchy`, { headers: this.#auth() })).timed;
  }

  async listTasks(workspaceId: string, listId: string, cursor?: string): Promise<Timed & { readonly tasks: readonly PoolTask[]; readonly nextCursor: string | null }> {
    const query = cursor === undefined ? 'limit=25' : `limit=25&cursor=${encodeURIComponent(cursor)}`;
    const { response, timed } = await this.#send(`/workspaces/${workspaceId}/lists/${listId}/tasks?${query}`, { headers: this.#auth() });
    if (timed.status !== 200) return { ...timed, tasks: [], nextCursor: null };
    const page = ListTasksOutput.parse(await response.json());
    return { ...timed, tasks: page.items.map((task) => ({ id: task.id, revision: task.revision })), nextCursor: page.nextCursor };
  }

  async readTask(workspaceId: string, taskId: string, path: '' | '/subtasks' | '/activity'): Promise<Timed> {
    return (await this.#send(`/workspaces/${workspaceId}/tasks/${taskId}${path}`, { headers: this.#auth() })).timed;
  }

  async myWork(workspaceId: string, today: string): Promise<Timed> {
    const weekStart = new Date(Date.parse(`${today}T00:00:00Z`));
    weekStart.setUTCDate(weekStart.getUTCDate() - weekStart.getUTCDay());
    const query = `today=${today}&weekStart=${weekStart.toISOString().slice(0, 10)}`;
    return (await this.#send(`/workspaces/${workspaceId}/my-work?${query}`, { headers: this.#auth() })).timed;
  }

  async patchTask(workspaceId: string, task: PoolTask, priority: TaskPriority): Promise<Timed & { readonly revision: number | undefined }> {
    const { response, timed } = await this.#send(`/workspaces/${workspaceId}/tasks/${task.id}`, {
      method: 'PATCH',
      headers: { ...this.#auth(), 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      body: JSON.stringify({ expectedRevision: task.revision, changes: { priority } }),
    });
    return { ...timed, revision: timed.status === 200 ? TaskOutput.parse(await response.json()).revision : undefined };
  }
}
