import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';

import { requireEnv, uniqueName } from './helpers.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function at(body: unknown, ...path: (string | number)[]): unknown {
  let current: unknown = body;
  for (const key of path) {
    if (typeof key === 'number') current = Array.isArray(current) ? current[key] : undefined;
    else current = isRecord(current) ? current[key] : undefined;
  }
  return current;
}

export function textAt(body: unknown, ...path: (string | number)[]): string {
  const value = at(body, ...path);
  if (typeof value !== 'string') throw new Error(`the response does not carry the text at ${path.join('.')}`);
  return value;
}

export function numberAt(body: unknown, ...path: (string | number)[]): number {
  const value = at(body, ...path);
  if (typeof value !== 'number') throw new Error(`the response does not carry the number at ${path.join('.')}`);
  return value;
}

export function listAt(body: unknown, ...path: (string | number)[]): unknown[] {
  const value = at(body, ...path);
  if (!Array.isArray(value)) throw new Error(`the response does not carry the list at ${path.join('.')}`);
  return value;
}

export function token(prefix = 'q'): string {
  return `${prefix}${randomUUID().replaceAll('-', '').slice(0, 9)}`;
}

export async function fillCredentials(page: Page, password = requireEnv('E2E_PASSWORD')): Promise<void> {
  await page.getByLabel('Email', { exact: true }).fill(requireEnv('E2E_EMAIL'));
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export async function signIn(page: Page): Promise<void> {
  await page.goto('/');
  await fillCredentials(page);
  await expect(page.getByRole('heading', { name: 'My work', level: 1 })).toBeVisible();
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface ApiResult {
  readonly status: number;
  readonly body: unknown;
}

export async function send(page: Page, method: Method, path: string, data?: unknown, headers: Record<string, string> = {}): Promise<ApiResult> {
  const response = await page.request.fetch(`/api${path}`, {
    method,
    ...(data === undefined ? {} : { data }),
    headers: method === 'GET' ? headers : { 'Idempotency-Key': randomUUID(), Origin: requireEnv('E2E_BASE_URL'), ...headers },
  });
  const text = await response.text();
  try {
    return { status: response.status(), body: text === '' ? null : JSON.parse(text) };
  } catch {
    return { status: response.status(), body: text };
  }
}

export async function api(page: Page, method: Method, path: string, data?: unknown): Promise<unknown> {
  const result = await send(page, method, path, data);
  expect(result.status, `${method} ${path}: ${JSON.stringify(result.body)}`).toBeLessThan(300);
  return result.body;
}

export async function workspaceOf(page: Page): Promise<{ id: string; actorId: string }> {
  const me = await api(page, 'GET', '/me');
  return { id: textAt(me, 'workspaces', 0, 'id'), actorId: textAt(me, 'workspaces', 0, 'actor', 'id') };
}

export async function createSpace(page: Page, ws: string, name: string): Promise<string> {
  return textAt(await api(page, 'POST', `/workspaces/${ws}/spaces`, { name }), 'id');
}

export async function createListIn(page: Page, ws: string, spaceId: string, name: string): Promise<string> {
  return textAt(await api(page, 'POST', `/workspaces/${ws}/lists`, { spaceId, name }), 'id');
}

export interface Area {
  readonly spaceId: string;
  readonly spaceName: string;
  readonly listId: string;
  readonly listName: string;
}

export async function createArea(page: Page, ws: string, prefix: string): Promise<Area> {
  const spaceName = uniqueName(`Space ${prefix}`);
  const listName = uniqueName(`List ${prefix}`);
  const spaceId = await createSpace(page, ws, spaceName);
  const listId = await createListIn(page, ws, spaceId, listName);
  return { spaceId, spaceName, listId, listName };
}

export interface TaskInput {
  readonly listId: string;
  readonly title: string;
  readonly descriptionMd?: string;
  readonly parentTaskId?: string;
  readonly taskType?: 'task' | 'bug' | 'improvement' | 'research' | 'milestone';
  readonly priority?: 'urgent' | 'high' | 'normal';
  readonly assigneeActorId?: string;
  readonly statusId?: string;
}

export interface CreatedTask {
  readonly id: string;
  readonly ref: string;
  readonly revision: number;
  readonly title: string;
}

export async function createTask(page: Page, ws: string, input: TaskInput): Promise<CreatedTask> {
  const body = await api(page, 'POST', `/workspaces/${ws}/tasks`, input);
  return { id: textAt(body, 'id'), ref: textAt(body, 'ref'), revision: numberAt(body, 'revision'), title: textAt(body, 'title') };
}

export async function createDoc(page: Page, ws: string, input: { title: string; listId: string; contentMd: string }): Promise<{ id: string; ref: string }> {
  const body = await api(page, 'POST', `/workspaces/${ws}/docs`, {
    title: input.title,
    location: { kind: 'list', id: input.listId },
    contentMd: input.contentMd,
  });
  return { id: textAt(body, 'id'), ref: textAt(body, 'ref') };
}

export async function setSpacePolicy(page: Page, ws: string, spaceId: string, aiPolicy: 'allowed' | 'local_only'): Promise<void> {
  await api(page, 'PUT', `/workspaces/${ws}/spaces/${spaceId}/ai-policy`, { aiPolicy });
}

export interface Agent {
  readonly token: string;
  readonly agentActorId: string;
  readonly connectionId: string;
  readonly name: string;
}

export async function createAgent(page: Page, ws: string): Promise<Agent> {
  const name = uniqueName('Agent');
  const created = await api(page, 'POST', `/workspaces/${ws}/connections`, {
    name,
    scopes: ['tasks:write', 'attachments:write', 'docs:write', 'docs:archive', 'structure:write'],
    places: [{ kind: 'workspace' }],
    expiresInDays: 30,
  });
  return { token: textAt(created, 'token'), agentActorId: textAt(created, 'connection', 'agent', 'id'), connectionId: textAt(created, 'connection', 'id'), name };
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

export interface McpClient {
  readonly call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  readonly callError: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  readonly close: () => Promise<void>;
}

export async function connectMcp(token: string): Promise<McpClient> {
  const client = new Client({ name: 'e2e-ai-and-search', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${requireEnv('E2E_API_URL')}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  await client.listTools();
  return {
    call: async (name, args) => {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      const json = assertTextEqualsStructured(result);
      expect(result.isError, `${name}: ${json}`).not.toBe(true);
      return result.structuredContent;
    },
    callError: async (name, args) => {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      assertTextEqualsStructured(result);
      expect(result.isError, name).toBe(true);
      return result.structuredContent;
    },
    close: () => client.close(),
  };
}

export interface ProviderBudget {
  readonly calls: number;
  readonly spentMicros: number;
  readonly reservedMicros: number;
  readonly inFlight: number;
  readonly limitMicros: number;
}

export async function aiBudgets(page: Page, ws: string): Promise<Record<string, ProviderBudget>> {
  const body = await api(page, 'GET', `/workspaces/${ws}/ai/providers`);
  const result: Record<string, ProviderBudget> = {};
  for (const provider of listAt(body, 'providers')) {
    result[textAt(provider, 'id')] = {
      calls: numberAt(provider, 'budget', 'calls'),
      spentMicros: numberAt(provider, 'budget', 'spentMicros'),
      reservedMicros: numberAt(provider, 'budget', 'reservedMicros'),
      inFlight: numberAt(provider, 'budget', 'inFlight'),
      limitMicros: numberAt(provider, 'budget', 'limitMicros'),
    };
  }
  return result;
}

export interface SseFrame {
  readonly event: string;
  readonly data: string;
}

export function parseSseFrames(text: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of text.split('\n\n')) {
    let event = '';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) event = line.slice('event: '.length);
      else if (line.startsWith('data: ')) data.push(line.slice('data: '.length));
    }
    if (event !== '') frames.push({ event, data: data.join('\n') });
  }
  return frames;
}

export async function askByApi(page: Page, workspaceId: string, conversationId: string | null, text: string): Promise<string> {
  const path = conversationId === null ? `/workspaces/${workspaceId}/chat/messages` : `/workspaces/${workspaceId}/chat/conversations/${conversationId}/messages`;
  const response = await page.request.post(`/api${path}`, {
    data: { messageId: randomUUID(), text, context: [], provider: 'fake', model: 'fake-chat' },
    headers: { Origin: requireEnv('E2E_BASE_URL') },
  });
  const body = await response.text();
  expect(response.status(), body.slice(0, 500)).toBe(200);
  const frames = parseSseFrames(body);
  expect(frames.at(-1)?.event, body.slice(-500)).toBe('done');
  const start = frames.find((frame) => frame.event === 'start');
  if (start === undefined) throw new Error('the response did not carry the start');
  return textAt(JSON.parse(start.data), 'conversationId');
}

export async function uploadFile(page: Page, workspaceId: string, name: string, bytes: Buffer, contentType: string): Promise<{ id: string; ref: string }> {
  const response = await page.request.post(`/api/workspaces/${workspaceId}/files?name=${encodeURIComponent(name)}`, {
    data: bytes,
    headers: { Origin: requireEnv('E2E_BASE_URL'), 'Content-Type': contentType },
  });
  const text = await response.text();
  expect(response.status(), text.slice(0, 500)).toBeLessThan(300);
  const body: unknown = JSON.parse(text);
  return { id: textAt(body, 'id'), ref: textAt(body, 'ref') };
}

export interface LiveStream {
  readonly frames: () => SseFrame[];
  readonly close: () => void;
}

export async function listenLiveEvents(context: BrowserContext): Promise<LiveStream> {
  const base = requireEnv('E2E_BASE_URL');
  const cookie = (await context.cookies(base)).map((item) => `${item.name}=${item.value}`).join('; ');
  const controller = new AbortController();
  const response = await fetch(`${base}/api/events`, { headers: { Cookie: cookie, Origin: base, Accept: 'text/event-stream' }, signal: controller.signal });
  expect(response.status).toBe(200);
  const frames: SseFrame[] = [];
  const reader = response.body?.getReader();
  if (reader === undefined) throw new Error('the stream has no body');
  const decoder = new TextDecoder();
  void (async () => {
    let pending = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        pending += decoder.decode(chunk.value, { stream: true });
        const cut = pending.lastIndexOf('\n\n');
        if (cut < 0) continue;
        frames.push(...parseSseFrames(pending.slice(0, cut + 2)));
        pending = pending.slice(cut + 2);
      }
    } catch {
      return;
    }
  })();
  return {
    frames: () => [...frames],
    close: () => {
      controller.abort();
    },
  };
}

export function chatPanel(page: Page): Locator {
  return page.getByRole('complementary', { name: 'AI chat' });
}

export async function openChat(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'AI chat', exact: true });
  await expect(toggle).toBeVisible();
  await expect(async () => {
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await page.keyboard.press('i');
    await expect(toggle).toHaveAttribute('aria-pressed', 'true', { timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(chatPanel(page).getByRole('textbox', { name: 'Message to Brain' })).toBeVisible();
}

export async function askInChat(page: Page, question: string): Promise<void> {
  const field = chatPanel(page).getByRole('textbox', { name: 'Message to Brain' });
  await field.fill(question);
  await field.press('Enter');
}

export function answers(page: Page): Locator {
  return chatPanel(page).getByRole('article', { name: "Brain's answer" });
}

export async function lastAnswerDone(page: Page): Promise<Locator> {
  const answer = answers(page).last();
  await expect(answer).toHaveAttribute('data-status', 'done');
  return answer;
}

export function conversationIdOf(page: Page): string {
  const id = new URL(page.url()).searchParams.get('chat');
  if (id === null || id === 'new') throw new Error(`the conversation has no id yet: ${page.url()}`);
  return id;
}

export function sseBody(events: readonly unknown[]): string {
  return events.map((event) => `event: ${textAt(event, 'type')}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function pickModel(page: Page, modelName: RegExp): Promise<void> {
  await chatPanel(page).getByRole('button', { name: /^Model: / }).click();
  await page.getByRole('menuitemradio', { name: modelName }).click();
}

export async function holdAnswers(page: Page, context: BrowserContext, workspaceId: string, count: number, provider = 'fake', model = 'fake-chat'): Promise<() => void> {
  const base = requireEnv('E2E_BASE_URL');
  const cookie = (await context.cookies(base)).map((item) => `${item.name}=${item.value}`).join('; ');
  const controllers: AbortController[] = [];
  const release = (): void => {
    for (const controller of controllers) controller.abort();
  };
  try {
    for (let index = 0; index < count; index += 1) {
      const controller = new AbortController();
      controllers.push(controller);
      const response = await fetch(`${base}/api/workspaces/${workspaceId}/chat/messages`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ messageId: randomUUID(), text: `Hold ${token()} and wait until stopped`, context: [], provider, model }),
        signal: controller.signal,
      });
      expect(response.status).toBe(200);
      const reader = response.body?.getReader();
      if (reader === undefined) throw new Error('the stream has no body');
      const decoder = new TextDecoder();
      let text = '';
      while (!/event: delta\ndata: [^\n]*\n\n/.test(text)) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('the stream closed before the first chunk');
        text += decoder.decode(chunk.value, { stream: true });
      }
    }
  } catch (error) {
    release();
    throw error;
  }
  return release;
}
