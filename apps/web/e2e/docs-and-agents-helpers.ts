import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, type APIRequestContext, type Locator, type Page, type WebSocketRoute } from '@playwright/test';

import { requireEnv, uniqueName } from './helpers.ts';

export type Fields = Record<string, unknown>;

export function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function valueAt(body: unknown, path: readonly (string | number)[]): unknown {
  let current: unknown = body;
  for (const key of path) {
    if (Array.isArray(current) && typeof key === 'number') current = current[key];
    else if (isRecord(current) && typeof key === 'string') current = current[key];
    else return undefined;
  }
  return current;
}

export function textAt(body: unknown, ...path: (string | number)[]): string {
  const value = valueAt(body, path);
  if (typeof value !== 'string') throw new Error(`the response does not carry text at ${path.join('.')}: ${JSON.stringify(body).slice(0, 400)}`);
  return value;
}

export function numberAt(body: unknown, ...path: (string | number)[]): number {
  const value = valueAt(body, path);
  if (typeof value !== 'number') throw new Error(`the response does not carry a number at ${path.join('.')}: ${JSON.stringify(body).slice(0, 400)}`);
  return value;
}

export function boolAt(body: unknown, ...path: (string | number)[]): boolean {
  const value = valueAt(body, path);
  if (typeof value !== 'boolean') throw new Error(`the response does not carry a boolean at ${path.join('.')}: ${JSON.stringify(body).slice(0, 400)}`);
  return value;
}

export function listAt(body: unknown, ...path: (string | number)[]): unknown[] {
  const value = valueAt(body, path);
  if (!Array.isArray(value)) throw new Error(`the response does not carry a list at ${path.join('.')}: ${JSON.stringify(body).slice(0, 400)}`);
  return value;
}

export function recordAt(body: unknown, ...path: (string | number)[]): Fields {
  const value = valueAt(body, path);
  if (!isRecord(value)) throw new Error(`the response does not carry an object at ${path.join('.')}: ${JSON.stringify(body).slice(0, 400)}`);
  return value;
}

export function rawAt(body: unknown, ...path: (string | number)[]): unknown {
  return valueAt(body, path);
}

export function webOrigin(): string {
  return requireEnv('E2E_BASE_URL');
}

export interface ApiReply {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

interface SendOptions {
  readonly key?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}

export class Api {
  readonly request: APIRequestContext;
  #workspaceId: string | undefined;

  constructor(request: APIRequestContext) {
    this.request = request;
  }

  async #parse(response: Awaited<ReturnType<APIRequestContext['get']>>): Promise<ApiReply> {
    const text = await response.text();
    let body: unknown = null;
    if (text !== '') {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    return { status: response.status(), headers: response.headers(), body };
  }

  #headers(options: SendOptions): Record<string, string> {
    const key = options.key === undefined ? randomUUID() : options.key;
    return { Origin: webOrigin(), ...(key === null ? {} : { 'Idempotency-Key': key }), ...options.headers };
  }

  async get(path: string): Promise<ApiReply> {
    return this.#parse(await this.request.get(`/api${path}`));
  }

  async post(path: string, data?: unknown, options: SendOptions = {}): Promise<ApiReply> {
    return this.#parse(await this.request.post(`/api${path}`, { ...(data === undefined ? {} : { data }), headers: this.#headers(options) }));
  }

  async patch(path: string, data: unknown, options: SendOptions = {}): Promise<ApiReply> {
    return this.#parse(await this.request.patch(`/api${path}`, { data, headers: this.#headers(options) }));
  }

  async delete(path: string, options: SendOptions = {}): Promise<ApiReply> {
    return this.#parse(await this.request.delete(`/api${path}`, { headers: this.#headers(options) }));
  }

  async upload(path: string, body: Buffer, contentType: string, options: SendOptions = {}): Promise<ApiReply> {
    return this.#parse(
      await this.request.post(`/api${path}`, {
        data: body,
        headers: { ...this.#headers({ key: null, ...options }), 'Content-Type': contentType },
      }),
    );
  }

  async ok(reply: Promise<ApiReply>, what: string): Promise<unknown> {
    const done = await reply;
    expect(done.status, `${what}: ${JSON.stringify(done.body).slice(0, 500)}`).toBeLessThan(300);
    return done.body;
  }

  async workspaceId(): Promise<string> {
    if (this.#workspaceId === undefined) {
      const me = await this.get('/me');
      this.#workspaceId = textAt(me.body, 'workspaces', 0, 'id');
    }
    return this.#workspaceId;
  }

  async ws(rest: string): Promise<string> {
    return `/workspaces/${await this.workspaceId()}${rest}`;
  }
}

export async function loginApi(request: APIRequestContext): Promise<Api> {
  const api = new Api(request);
  const reply = await api.post('/auth/login', { email: requireEnv('E2E_EMAIL'), password: requireEnv('E2E_PASSWORD') }, { key: null });
  expect(reply.status, 'the login through the API').toBeLessThan(300);
  return api;
}

export interface Space {
  readonly id: string;
  readonly name: string;
}

export async function productSpace(api: Api): Promise<Space> {
  const hierarchy = await api.get(await api.ws('/hierarchy'));
  const spaces = listAt(hierarchy.body, 'spaces');
  const found = spaces.find((space) => textAt(space, 'name') === 'Product') ?? spaces[0];
  if (found === undefined) throw new Error('the hierarchy has no space');
  return { id: textAt(found, 'id'), name: textAt(found, 'name') };
}

export interface CreatedDoc {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
}

export async function createDoc(api: Api, input: { title: string; contentMd?: string; location?: unknown }): Promise<CreatedDoc> {
  const location = input.location ?? { kind: 'space', id: (await productSpace(api)).id };
  const body = await api.ok(
    api.post(await api.ws('/docs'), { title: input.title, location, ...(input.contentMd === undefined ? {} : { contentMd: input.contentMd }) }),
    'create the doc',
  );
  return { id: textAt(body, 'id'), ref: textAt(body, 'ref'), title: input.title };
}

export async function readDoc(api: Api, ref: string): Promise<ApiReply> {
  return api.get(await api.ws(`/docs/${ref}`));
}

export async function docContent(api: Api, ref: string): Promise<string> {
  const reply = await readDoc(api, ref);
  return reply.status === 200 ? textAt(reply.body, 'contentMd') : `HTTP ${String(reply.status)}`;
}

export function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

export async function createListApi(api: Api, spaceId: string, name: string): Promise<string> {
  const body = await api.ok(api.post(await api.ws('/lists'), { spaceId, name }), 'create the list');
  return textAt(body, 'id');
}

export interface CreatedTask {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly revision: number;
}

export async function createTaskApi(api: Api, listId: string, title: string): Promise<CreatedTask> {
  const body = await api.ok(api.post(await api.ws('/tasks'), { listId, title }), 'create the task');
  return { id: textAt(body, 'id'), ref: textAt(body, 'ref'), title, revision: numberAt(body, 'revision') };
}

export async function createListWithTask(api: Api, prefix: string): Promise<{ listId: string; listName: string; task: CreatedTask }> {
  const space = await productSpace(api);
  const listName = uniqueName(`List ${prefix}`);
  const listId = await createListApi(api, space.id, listName);
  const task = await createTaskApi(api, listId, uniqueName(`Task ${prefix}`));
  return { listId, listName, task };
}

export const ALL_SCOPES = ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'] as const;

export interface AgentSession {
  readonly token: string;
  readonly agentId: string;
  readonly agentName: string;
  readonly connectionId: string;
  readonly sessionName: string;
  readonly periodId: () => Promise<string>;
}

export async function latestPeriodId(api: Api, connectionId: string): Promise<string> {
  const body = await api.ok(api.get(await api.ws(`/agent-sessions?connectionId=${connectionId}`)), 'list the periods of the connection');
  const [first] = listAt(body, 'items');
  if (first === undefined) throw new Error('the connection has no work period yet');
  return textAt(first, 'id');
}

export async function periodTotals(api: Api, periodId: string): Promise<Record<string, number>> {
  const body = await api.ok(api.get(await api.ws(`/agent-sessions/${periodId}/writes?limit=1`)), 'read the writes of the period');
  return Object.fromEntries(listAt(body, 'totals').map((total) => [textAt(total, 'operation'), numberAt(total, 'count')]));
}

export async function createAgentSession(api: Api, prefix = 'Agent'): Promise<AgentSession> {
  const agentName = uniqueName(prefix);
  const body = await api.ok(
    api.post(await api.ws('/connections'), { name: agentName, scopes: ALL_SCOPES, places: [{ kind: 'workspace' }], expiresInDays: 30 }),
    'create the connection',
  );
  const connectionId = textAt(body, 'connection', 'id');
  return {
    token: textAt(body, 'token'),
    agentId: textAt(body, 'connection', 'agent', 'id'),
    agentName,
    connectionId,
    sessionName: agentName,
    periodId: () => latestPeriodId(api, connectionId),
  };
}

export interface McpReply {
  readonly isError: boolean;
  readonly fields: Fields;
  readonly json: string;
}

export function assertTextEqualsStructured(result: { readonly content: readonly unknown[]; readonly structuredContent?: unknown }): string {
  if (result.content.length !== 1) throw new Error(`the result must have exactly one content block, it has ${String(result.content.length)}`);
  const [block] = result.content;
  if (!isTextBlock(block)) throw new Error('the only content block must be a text block');
  if (result.structuredContent === undefined) throw new Error('the result has no structuredContent');
  if (block.text !== JSON.stringify(result.structuredContent)) throw new Error('the text of the result is not the JSON of structuredContent');
  return block.text;
}

function isTextBlock(block: unknown): block is { readonly type: 'text'; readonly text: string } {
  return typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string';
}

export interface McpSession {
  readonly call: (name: string, args: Fields) => Promise<Fields>;
  readonly callRaw: (name: string, args: Fields) => Promise<McpReply>;
  readonly readResource: (uri: string) => Promise<{ mimeType: string; text: string }>;
  readonly toolDescription: (name: string) => Promise<string>;
  readonly close: () => Promise<void>;
}

export async function connectMcp(token: string, name = 'e2e-docs-and-agents'): Promise<McpSession> {
  const client = new Client({ name, version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${requireEnv('E2E_API_URL')}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools();
  const callRaw = async (tool: string, args: Fields): Promise<McpReply> => {
    const result = CallToolResultSchema.parse(await client.callTool({ name: tool, arguments: args }));
    const json = assertTextEqualsStructured(result);
    return { isError: result.isError === true, fields: isRecord(result.structuredContent) ? result.structuredContent : {}, json };
  };
  return {
    callRaw,
    call: async (tool, args) => {
      const reply = await callRaw(tool, args);
      expect(reply.isError, `${tool}: ${reply.json.slice(0, 400)}`).toBe(false);
      return reply.fields;
    },
    readResource: async (uri) => {
      const result = await client.readResource({ uri });
      const first = result.contents[0];
      if (first === undefined || !('text' in first)) throw new Error(`the resource ${uri} did not return text`);
      return { mimeType: first.mimeType ?? '', text: first.text };
    },
    toolDescription: async (name) => (await client.listTools()).tools.find((tool) => tool.name === name)?.description ?? '',
    close: () => client.close(),
  };
}

export async function withMcp<T>(token: string, body: (mcp: McpSession) => Promise<T>): Promise<T> {
  const mcp = await connectMcp(token);
  try {
    return await body(mcp);
  } finally {
    await mcp.close();
  }
}

export function newKey(): string {
  return randomUUID();
}

export function openDocRef(page: Page): string {
  const ref = new URL(page.url()).pathname.split('/').pop();
  if (ref === undefined || !/^DOC-\d+$/.test(ref)) throw new Error(`the address is not a doc's: ${page.url()}`);
  return ref;
}

export function docEditor(page: Page, title: string): Locator {
  return page.getByRole('textbox', { name: title, exact: true });
}

export function docStatus(page: Page): Locator {
  return page.locator('[data-slot="doc-status"]');
}

export async function openDocEditor(page: Page, ref: string, title: string): Promise<Locator> {
  await page.goto(`/docs/${ref}`);
  const editor = docEditor(page, title);
  await expect(editor).toBeVisible();
  await expect(docStatus(page)).toHaveText(/^(Synced, saving…|Saved( at \d{1,2}:\d{2} [AP]M)?)$/);
  return editor;
}

export function blockMenuSearch(page: Page): Locator {
  return page.getByPlaceholder('Search blocks', { exact: true });
}

export function blockMenuOption(page: Page, label: string): Locator {
  return page.getByRole('option', { name: label, exact: false }).filter({ hasText: new RegExp(`^${label}`) });
}

export async function expectEmptyEditor(page: Page, title: string): Promise<void> {
  const editor = docEditor(page, title);
  await expect(editor).toBeVisible();
  await expect(editor.locator('[data-slate-string="true"]')).toHaveCount(0);
  await expect(editor.locator('p')).toHaveCount(1);
}

export async function openNewParagraph(page: Page, editor: Locator): Promise<void> {
  const paragraphs = editor.locator('p');
  const before = await paragraphs.count();
  await paragraphs.last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(paragraphs).toHaveCount(before + 1);
  await expect(editor).toBeFocused();
}

export async function typeAtEnd(page: Page, editor: Locator, text: string): Promise<void> {
  await openNewParagraph(page, editor);
  await page.keyboard.type(text);
}

export async function quietWindow(page: Page, ms: number): Promise<void> {
  await page.evaluate((duration) => new Promise<void>((resolve) => setTimeout(resolve, duration)), ms);
}

export async function holdCollabReplies(page: Page): Promise<{ readonly hold: () => void; readonly release: () => void }> {
  let held = false;
  const queue: { route: WebSocketRoute; message: string | Buffer }[] = [];
  await page.routeWebSocket(/\/collab/, (route) => {
    const server = route.connectToServer();
    route.onMessage((message) => {
      server.send(message);
    });
    server.onMessage((message) => {
      if (held) queue.push({ route, message });
      else route.send(message);
    });
  });
  return {
    hold: () => {
      held = true;
    },
    release: () => {
      held = false;
      for (const entry of queue.splice(0)) entry.route.send(entry.message);
    },
  };
}

export async function cutCollabSends(page: Page): Promise<{ readonly cut: () => void; readonly restore: () => Promise<void> }> {
  let cut = false;
  const live: { route: WebSocketRoute; server: WebSocketRoute }[] = [];
  await page.routeWebSocket(/\/collab/, (route) => {
    const server = route.connectToServer();
    live.push({ route, server });
    route.onMessage((message) => {
      if (!cut) server.send(message);
    });
    server.onMessage((message) => {
      route.send(message);
    });
  });
  return {
    cut: () => {
      cut = true;
    },
    restore: async () => {
      cut = false;
      for (const { route, server } of live.splice(0)) {
        await server.close().catch(() => undefined);
        await route.close({ code: 4000, reason: 'restored' }).catch(() => undefined);
      }
    },
  };
}

export async function expectSaved(page: Page): Promise<void> {
  await expect(docStatus(page)).toHaveText(/^Saved( at \d{1,2}:\d{2}\s[AP]M)?$/, { timeout: 15_000 });
}

export function trackWebSockets(page: Page): { readonly urls: () => string[]; readonly open: () => string[] } {
  const sockets: { url: string; closed: boolean }[] = [];
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      for (const entry of sockets) entry.closed = true;
    }
  });
  page.on('websocket', (socket) => {
    const entry = { url: socket.url(), closed: false };
    sockets.push(entry);
    socket.on('close', () => {
      entry.closed = true;
    });
  });
  return {
    urls: () => sockets.map((socket) => socket.url),
    open: () => sockets.filter((socket) => !socket.closed).map((socket) => socket.url),
  };
}

export async function watchDocStatus(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    const read = (): void => {
      const text = document.querySelector('[data-slot="doc-status"]')?.textContent.trim() ?? '';
      if (text !== '' && seen.at(-1) !== text) seen.push(text);
    };
    Reflect.set(window, '__docStatusSeen', seen);
    read();
    new MutationObserver(read).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  return async () =>
    page.evaluate(() => {
      const seen: unknown = Reflect.get(window, '__docStatusSeen');
      return Array.isArray(seen) ? seen.map(String) : [];
    });
}

export function trackConsoleErrors(page: Page): () => string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => {
    errors.push(error.message);
  });
  return () => errors;
}

export async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill(requireEnv('E2E_EMAIL'));
  await page.getByLabel('Password', { exact: true }).fill(requireEnv('E2E_PASSWORD'));
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
}

export function docEditorUnderPanel(page: Page, title: string): Locator {
  return page.getByRole('textbox', { name: title, exact: true, includeHidden: true });
}

export async function openVersionHistory(page: Page, ref: string): Promise<Locator> {
  await page.getByRole('main').getByRole('button', { name: `More actions for ${ref}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Version history' }).click();
  const panel = page.getByRole('dialog', { name: 'Version history' });
  await expect(panel).toBeVisible();
  return panel;
}

export function versionEntry(panel: Locator, phrase: RegExp): Locator {
  return panel.getByRole('button', { name: new RegExp(`^Version \\d+, ${phrase.source}`) });
}

export async function expectRestoreAccepted(page: Page, action: () => Promise<void>): Promise<string> {
  const [response] = await Promise.all([
    page.waitForResponse((reply) => reply.request().method() === 'POST' && /\/docs\/[^/]+\/versions\/[^/]+\/restore$/.test(new URL(reply.url()).pathname)),
    action(),
  ]);
  expect(response.status()).toBe(200);
  return response.url();
}
