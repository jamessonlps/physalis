import { createAiRuntime, loadSdkModule, readAiEnv, type AiRuntime } from '@physalis/ai';
import {
  ActorId,
  AI_DESCRIPTION_MAX,
  AiDescriptionPreview,
  AiFilterPreview,
  AiSubtasksPreview,
  conflict,
  ErrorResponse,
  FilterGroup,
  SpaceId,
  StatusId,
  TITLE_MAX_LENGTH,
  forbidden,
  notFound,
  validation,
  type AiListContext,
  type AiTaskContext,
} from '@physalis/contracts';
import { DomainFailure, type ApiCore } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createOpenApiDocument } from '../../platform/openapi/document.ts';
import { BEARER, createTestApp, ORIGIN, TEST_AI, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';

afterEach(() => {
  vi.useRealTimers();
});

const BASE = `/workspaces/${WORKSPACE_ID}`;
const SPACE_ID = SpaceId.parse(randomUUID());
const LIST_ID = randomUUID();
const SECRET_KEY = `key-${randomUUID()}`;
const TITLE = 'Confidential title Zephyrus';
const COMMENT = 'Comment confidential Quasar';
const PHRASE = 'urgent tasks with no assignee';
const POST = { method: 'POST', headers: { 'Content-Type': 'application/json', ...BEARER } } as const;

const taskContext = (overrides: Partial<AiTaskContext> = {}): AiTaskContext => ({
  spaceId: SPACE_ID,
  localOnly: false,
  title: TITLE,
  taskType: 'bug',
  description: '',
  parentTitle: null,
  subtasks: ['Reproduce the error'],
  checklist: [],
  comments: [COMMENT],
  counts: { subtasks: 1, checklist: 0, comments: 1 },
  ...overrides,
});

const PEOPLE = { me: ActorId.parse(randomUUID()), agent: ActorId.parse(randomUUID()) };
const listContext = (overrides: Partial<AiListContext> = {}): AiListContext => ({
  spaceId: SPACE_ID,
  localOnly: false,
  fields: [],
  statuses: [{ id: StatusId.parse(randomUUID()), name: 'To do', group: 'not_started' }],
  people: [
    { id: PEOPLE.me, name: 'Person', kind: 'user', isSelf: true },
    { id: PEOPLE.agent, name: 'Agent', kind: 'agent', isSelf: false },
  ],
  tags: [],
  ...overrides,
});

function memoryBudget(reserve?: ApiCore['reserveAiCall']) {
  const reserved: unknown[] = [];
  const settled: unknown[] = [];
  const released: unknown[] = [];
  const core: Partial<ApiCore> = {
    reserveAiCall:
      reserve ??
      ((_ctx, input) => {
        reserved.push(input);
        return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' });
      }),
    settleAiCall: (_ctx, usageId, input) => {
      settled.push(input);
      return Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros });
    },
    releaseAiCall: (_ctx, usageId, input) => {
      released.push(input);
      return Promise.resolve({ usageId, state: 'released' });
    },
  };
  return { core, reserved, settled, released };
}

function runtimeReplying(reply: string | Error | ((signal: AbortSignal | undefined) => Promise<string>)): { runtime: AiRuntime; calls: () => number } {
  let calls = 0;
  const runtime = createAiRuntime({
    env: readAiEnv({ AI_PROVIDER: 'fake' }),
    loadModule: (name) =>
      name === 'ai'
        ? Promise.resolve({
            generateText: async (options: { abortSignal?: AbortSignal }) => {
              calls += 1;
              if (reply instanceof Error) throw reply;
              const text = typeof reply === 'string' ? reply : await reply(options.abortSignal);
              return { text, usage: { inputTokens: 10, outputTokens: 5 }, finishReason: 'stop' };
            },
          })
        : loadSdkModule(name),
  });
  return { runtime, calls: () => calls };
}

function create(options: { task?: AiTaskContext; list?: AiListContext; ai?: AiRuntime; core?: Partial<ApiCore> } = {}) {
  const budget = memoryBudget();
  const getTaskAiContext = vi.fn<ApiCore['getTaskAiContext']>(() => Promise.resolve(options.task ?? taskContext()));
  const getListAiContext = vi.fn<ApiCore['getListAiContext']>(() => Promise.resolve(options.list ?? listContext()));
  const app = createTestApp({ core: { ...budget.core, getTaskAiContext, getListAiContext, ...options.core }, ai: options.ai ?? TEST_AI });
  return { ...app, ...budget, getTaskAiContext, getListAiContext };
}

const post = (path: string, body: unknown = {}, headers: Record<string, string> = {}): [string, RequestInit] => [`${BASE}${path}`, { ...POST, headers: { ...POST.headers, ...headers }, body: JSON.stringify(body) }];
const description = (task = 'TASK-1', body: unknown = {}) => post(`/tasks/${task}/ai/description`, body);
const subtasks = (task = 'TASK-1', body: unknown = {}) => post(`/tasks/${task}/ai/subtasks`, body);
const filter = (body: unknown = { phrase: PHRASE, today: '2026-11-19' }, headers: Record<string, string> = {}) => post(`/lists/${LIST_ID}/ai/filter`, body, headers);

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

describe('[api:ai-app-routes] the three previews', () => {
  it('[api:ai-app-routes] the description returns the Markdown, what the model read, the provider and the model, and accepts the task’s id and ref', async () => {
    const { app, getTaskAiContext, reserved, settled, released } = create({ task: taskContext({ parentTitle: 'Launch version 2' }) });
    const id = randomUUID();

    for (const task of [id, 'TASK-12']) {
      const response = await app.request(...description(task));

      expect(response.status).toBe(200);
      const preview = AiDescriptionPreview.parse(await response.json());
      expect(preview.markdown).toContain(TITLE);
      expect(preview.markdown).toContain('Launch version 2');
      expect(preview.basis).toEqual([
        { kind: 'title', count: null },
        { kind: 'parent', count: null },
        { kind: 'subtasks', count: 1 },
        { kind: 'comments', count: 1 },
      ]);
      expect([preview.provider, preview.model]).toEqual(['fake', 'fake-chat']);
      expect(getTaskAiContext).toHaveBeenLastCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), task, 'description');
    }
    expect(reserved).toHaveLength(2);
    expect(reserved[0]).toMatchObject({ provider: 'fake', model: 'fake-chat', feature: 'task_description', scopeSpaceIds: [SPACE_ID], providerKind: 'cloud' });
    expect(settled).toHaveLength(2);
    expect(released).toEqual([]);
  });

  it('[api:ai-app-routes] the subtasks return only new titles, at most eight, and `titles: []` is a result, not an error', async () => {
    const { app, getTaskAiContext } = create({ task: taskContext({ subtasks: ['Reproduce the error'] }) });

    const response = await app.request(...subtasks('TASK-1'));

    expect(response.status).toBe(200);
    const preview = AiSubtasksPreview.parse(await response.json());
    expect(preview.titles.length).toBeGreaterThanOrEqual(1);
    expect(preview.titles.length).toBeLessThanOrEqual(8);
    expect(preview.titles.map((title) => title.toLowerCase())).not.toContain('reproduce the error');
    expect(new Set(preview.titles).size).toBe(preview.titles.length);
    expect(getTaskAiContext).toHaveBeenCalledWith(expect.anything(), 'TASK-1', 'subtasks');

    const { runtime } = runtimeReplying('{"titles":["Reproduce the error"]}');
    const empty = create({ ai: runtime, task: taskContext({ subtasks: ['Reproduce the error'] }) });
    const emptyResponse = await empty.app.request(...subtasks());
    expect(emptyResponse.status).toBe(200);
    expect(AiSubtasksPreview.parse(await emptyResponse.json()).titles).toEqual([]);
  });

  it('[api:ai-app-long-title-discarded] a title above the limit is discarded and the others stay (200); the description that overflows after normalization stays 502 invalid_output', async () => {
    const longTitle = 'x'.repeat(TITLE_MAX_LENGTH - 5);
    const fake = create({ task: taskContext({ title: longTitle, subtasks: [] }) });
    const fakeResponse = await fake.app.request(...subtasks());
    expect(fakeResponse.status).toBe(200);
    expect(AiSubtasksPreview.parse(await fakeResponse.json()).titles).toEqual(['Find the root cause', 'Fix and cover with a test', 'Check in another sample list']);

    const tooLong = 'y'.repeat(TITLE_MAX_LENGTH + 1);
    const { runtime, calls } = runtimeReplying(JSON.stringify({ titles: ['First step', tooLong, 'Second step'] }));
    const { app, settled, released } = create({ ai: runtime, task: taskContext({ subtasks: [] }) });
    const response = await app.request(...subtasks());
    expect(response.status).toBe(200);
    expect(AiSubtasksPreview.parse(await response.json()).titles).toEqual(['First step', 'Second step']);
    expect(calls()).toBe(1);
    expect(settled).toHaveLength(1);
    expect(released).toEqual([]);

    const exact = 'z'.repeat(AI_DESCRIPTION_MAX);
    const fits = create({ ai: runtimeReplying(JSON.stringify({ markdown: `  ${exact}\n\n` })).runtime });
    const fitsResponse = await fits.app.request(...description());
    expect(fitsResponse.status).toBe(200);
    expect(AiDescriptionPreview.parse(await fitsResponse.json()).markdown).toBe(exact);

    const over = create({ ai: runtimeReplying(JSON.stringify({ markdown: `${exact}z` })).runtime });
    const overResponse = await over.app.request(...description());
    expect(overResponse.status).toBe(502);
    expect((await errorOf(overResponse)).details).toEqual({ aiFailure: 'invalid_output' });
    expect(over.settled).toHaveLength(1);
    expect(over.released).toEqual([]);
  });

  it('[api:ai-app-routes] the filter by phrase returns a valid group only with what exists in the list, and `filter: null` is "did not understand", not an error', async () => {
    const { app, getListAiContext, reserved } = create();

    const response = await app.request(...filter());

    expect(response.status).toBe(200);
    const preview = AiFilterPreview.parse(await response.json());
    expect(FilterGroup.parse(preview.filter)).toEqual(preview.filter);
    expect(preview.filter).toMatchObject({ kind: 'group', combinator: 'and' });
    expect(JSON.stringify(preview.filter)).toContain('priority');
    expect(preview.basis).toEqual([
      { kind: 'fields', count: 0 },
      { kind: 'people', count: 2 },
    ]);
    expect(getListAiContext).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE_ID }), LIST_ID);
    expect(reserved[0]).toMatchObject({ feature: 'filter_phrase', scopeSpaceIds: [SPACE_ID] });

    const nonsense = await app.request(...filter({ phrase: 'asdf qwer zxcv', today: '2026-11-19' }));
    expect(nonsense.status).toBe(200);
    expect(AiFilterPreview.parse(await nonsense.json()).filter).toBeNull();
  });

  it('[api:ai-app-routes] the model that cites a nonexistent status or writes outside the filter format leaves no garbage: the condition disappears or the action gives invalid_output', async () => {
    const ghost = randomUUID();
    const { runtime } = runtimeReplying(
      JSON.stringify({ filter: { combinator: 'and', children: [{ field: 'status', operator: 'in', value: [ghost] }, { field: 'priority', operator: 'in', value: ['urgent'] }] } }),
    );
    const { app } = create({ ai: runtime });

    const preview = AiFilterPreview.parse(await (await app.request(...filter())).json());

    expect(JSON.stringify(preview.filter)).not.toContain(ghost);
    expect(preview.filter?.children).toHaveLength(1);

    const broken = create({ ai: runtimeReplying('{"filter":{"combinator":"and","children":[{"field":"banana","operator":"is","value":1}]}}').runtime });
    const failed = await broken.app.request(...filter());
    expect(failed.status).toBe(502);
    expect((await errorOf(failed)).details).toEqual({ aiFailure: 'invalid_output' });
  });
});

describe('[api:ai-app-routes] the request', () => {
  it('[api:ai-app-routes] the task body is empty (an extra field gives 422) and the filter one requires the trimmed phrase from 1 to 300 and `today`', async () => {
    const { app, getTaskAiContext, getListAiContext } = create();
    const cases: readonly [string, [string, RequestInit], string][] = [
      ['more field in the description', description('TASK-1', { extra: true }), 'body'],
      ['more field in the subtasks', subtasks('TASK-1', { extra: true }), 'body'],
      ['filter without today', filter({ phrase: PHRASE }), 'body.today'],
      ['filter with invalid today', filter({ phrase: PHRASE, today: '19/11/2026' }), 'body.today'],
      ['blank sentence', filter({ phrase: '   ', today: '2026-11-19' }), 'body.phrase'],
      ['phrase above 300', filter({ phrase: 'a'.repeat(301), today: '2026-11-19' }), 'body.phrase'],
      ['more field in the filter', filter({ phrase: PHRASE, today: '2026-11-19', extra: 1 }), 'body'],
      ['list that is not UUID', post('/lists/not-a-uuid/ai/filter', { phrase: PHRASE, today: '2026-11-19' }), 'path.listId'],
    ];
    for (const [name, request, path] of cases) {
      const response = await app.request(...request);

      expect(response.status, name).toBe(422);
      const error = await errorOf(response);
      expect(error.code, name).toBe('validation');
      expect(JSON.stringify(error.details?.issues), name).toContain(path === 'body' ? '"body"' : path.split('.')[1]);
    }
    expect(getTaskAiContext).not.toHaveBeenCalled();
    expect(getListAiContext).not.toHaveBeenCalled();
  });

  it('[api:ai-app-routes] the trimmed phrase of 300 characters and without Idempotency-Key passes', async () => {
    const { app } = create();

    const response = await app.request(...filter({ phrase: `  ${'a'.repeat(300)}  `, today: '2026-11-19' }));

    expect(response.status).toBe(200);
  });

  it('[api:ai-app-routes] without session gives 401 and an outside Origin gives 403, before reading context or reserving', async () => {
    const { app, getTaskAiContext, reserved } = create();

    for (const [path, init] of [description(), subtasks(), filter()]) {
      const noSession = await app.request(path, { ...init, headers: { 'Content-Type': 'application/json', Origin: ORIGIN } });
      expect(noSession.status, path).toBe(401);
      const foreignOrigin = await app.request(path, { ...init, headers: { ...POST.headers, Origin: 'http://another-origin.test' } });
      expect(foreignOrigin.status, path).toBe(403);
      const sameOrigin = await app.request(path, { ...init, headers: { ...POST.headers, Origin: ORIGIN } });
      expect(sameOrigin.status, path).toBe(200);
    }
    expect(getTaskAiContext).toHaveBeenCalledTimes(2);
    expect(reserved).toHaveLength(3);
  });

  it('[api:ai-app-routes] what the core refuses when reading the context becomes the right status, without calling the model: 403 for agent, 404 and 422 `task_is_subtask`', async () => {
    const budget = memoryBudget();
    const subtask = validation([{ path: ['path', 'task'], code: 'task_is_subtask' }]);
    const table: readonly [string, ApiCore['getTaskAiContext'], number, string][] = [
      ['agent', () => Promise.reject(new DomainFailure(forbidden())), 403, 'forbidden'],
      ['task that no longer exists, deleted, archived or from other workspace', () => Promise.reject(new DomainFailure(notFound('task'))), 404, 'not_found'],
      ['subtask asking for subtasks', () => Promise.reject(new DomainFailure(subtask)), 422, 'validation'],
    ];
    for (const [name, reject, status, code] of table) {
      const { app, reserved } = create({ core: { getTaskAiContext: reject, ...budget.core } });

      const response = await app.request(...subtasks());

      expect(response.status, name).toBe(status);
      const error = await errorOf(response);
      expect(error.code, name).toBe(code);
      if (status === 422) expect(error.details).toEqual({ issues: [{ path: ['path', 'task'], code: 'task_is_subtask' }] });
      expect(reserved, name).toEqual([]);
    }
    const list = create({ core: { getListAiContext: () => Promise.reject(new DomainFailure(notFound('list'))) } });
    expect((await list.app.request(...filter())).status).toBe(404);
    expect(list.reserved).toEqual([]);
  });
});

describe('[api:ai-app-routes] refusals and failures', () => {
  it('[api:ai-app-routes] the budget conflicts follow the current mapping (409) and the model is not called', async () => {
    for (const reason of ['ai_daily_limit', 'ai_too_many_calls'] as const) {
      const replying = runtimeReplying('{"markdown":"x"}');
      const { app } = create({ ai: replying.runtime, core: { reserveAiCall: () => Promise.reject(new DomainFailure(conflict(reason))) } });

      const response = await app.request(...description());

      expect(response.status, reason).toBe(409);
      expect(await errorOf(response)).toMatchObject({ code: 'conflict', details: { reason } });
      expect(replying.calls(), reason).toBe(0);
    }
  });

  it('[api:ai-app-routes] local-only space without a local model, with cloud available, is 409 `ai_policy_local_only`, without reserving or calling the model', async () => {
    const replying = runtimeReplying('{"markdown":"x"}');
    const onlyCloud: AiRuntime = { ...replying.runtime, appModels: { cloud: { provider: 'fake', model: 'fake-chat' }, local: null } };
    const { app, reserved } = create({ ai: onlyCloud, task: taskContext({ localOnly: true }), list: listContext({ localOnly: true }) });

    for (const request of [description(), subtasks(), filter()]) {
      const response = await app.request(...request);

      expect(response.status).toBe(409);
      expect(await errorOf(response)).toMatchObject({ code: 'conflict', details: { reason: 'ai_policy_local_only' } });
    }
    expect(reserved).toEqual([]);
    expect(replying.calls()).toBe(0);
  });

  it('[api:ai-app-routes] local-only space uses the local model, and the preview says which provider answered', async () => {
    const { app, reserved } = create({ task: taskContext({ localOnly: true }) });

    const preview = AiDescriptionPreview.parse(await (await app.request(...description())).json());

    expect([preview.provider, preview.model]).toEqual(['fake_local', 'fake-local-chat']);
    expect(preview.markdown).toContain('**What to do**');
    expect(reserved[0]).toMatchObject({ provider: 'fake_local', providerKind: 'local' });
  });

  it('[api:ai-app-routes] without a model (not even the catalog default, with no cloud provider available) or with the provider without a key is 502 ai_failed `not_configured`, without reserving', async () => {
    const none = createAiRuntime({ env: readAiEnv({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }) });
    const noKey = createAiRuntime({ env: readAiEnv({ AI_APP_MODEL: 'anthropic/claude-haiku-5-5' }) });
    for (const runtime of [none, noKey]) {
      const { app, reserved } = create({ ai: runtime });

      for (const request of [description(), subtasks(), filter()]) {
        const response = await app.request(...request);

        expect(response.status).toBe(502);
        expect(await errorOf(response)).toMatchObject({ code: 'ai_failed', details: { aiFailure: 'not_configured' } });
      }
      expect(reserved).toEqual([]);
    }
  });

  it('[api:ai-app-routes] a provider failure is 502 ai_failed with the reason, without the SDK message, the key, the task text or the phrase, and the reservation is released', async () => {
    const causes: readonly [Error, string][] = [
      [Object.assign(new Error(`401 with the key ${SECRET_KEY} to ${TITLE}`), { statusCode: 401 }), 'provider_auth'],
      [Object.assign(new Error('429'), { statusCode: 429 }), 'provider_rate_limit'],
      [Object.assign(new Error('503'), { statusCode: 503 }), 'provider_unavailable'],
      [new Error(`anything ${COMMENT} ${PHRASE}`), 'provider_error'],
    ];
    for (const [failure, aiFailure] of causes) {
      const { runtime } = runtimeReplying(failure);
      const { app, released, settled, logs } = create({ ai: runtime });

      const response = await app.request(...filter());

      expect(response.status, aiFailure).toBe(502);
      const body = await response.text();
      expect(JSON.parse(body)).toMatchObject({ error: { code: 'ai_failed', details: { aiFailure } } });
      for (const secret of [SECRET_KEY, TITLE, COMMENT, PHRASE, 'key']) {
        expect(body, aiFailure).not.toContain(secret);
        expect(logs.text(), aiFailure).not.toContain(secret);
      }
      expect(released, aiFailure).toEqual([{ errorCode: aiFailure }]);
      expect(settled, aiFailure).toEqual([]);
      expect(logs.parsed()).toContainEqual(expect.objectContaining({ action: 'filter', provider: 'fake', ai_failure: aiFailure, trace_id: response.headers.get('X-Trace-Id') }));
    }
  });

  it('[api:ai-app-routes] the exceeded deadline is 502 `timeout`, and the output out of format is 502 `invalid_output` with the cost settled (the reservation is not released) and without the model text', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const fast = createAiRuntime({
      env: readAiEnv({ AI_PROVIDER: 'fake', AI_CALL_TIMEOUT_SECONDS: '5' }),
      loadModule: (name) => (name === 'ai' ? Promise.resolve({ generateText: () => new Promise<never>(() => undefined) }) : loadSdkModule(name)),
    });
    const timed = create({ ai: fast });
    const waiting = timed.app.request(...description());
    await vi.advanceTimersByTimeAsync(5_001);
    const response = await waiting;
    expect(response.status).toBe(502);
    expect((await errorOf(response)).details).toEqual({ aiFailure: 'timeout' });
    expect(timed.released).toEqual([{ errorCode: 'timeout' }]);

    for (const text of ['garbage without JSON', '{"markdown":"x","extra":1}', '{"markdown":"   "}']) {
      const { app, settled, released } = create({ ai: runtimeReplying(text).runtime });

      const invalid = await app.request(...description());

      expect(invalid.status, text).toBe(502);
      const body = await invalid.text();
      expect(JSON.parse(body)).toMatchObject({ error: { code: 'ai_failed', details: { aiFailure: 'invalid_output' } } });
      expect(body).not.toContain('garbage');
      expect(settled, text).toHaveLength(1);
      expect(released, text).toEqual([]);
    }
  });

  it('[api:ai-app-routes] the client that aborts: the call stops, the reservation is released with `aborted`, nothing is settled and the response is 499 without body', async () => {
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    const { runtime } = runtimeReplying(
      (signal) =>
        new Promise<string>((_resolve, reject) => {
          started();
          signal?.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const { app, released, settled } = create({ ai: runtime });
    const controller = new AbortController();

    const [path, init] = description('TASK-1');
    const aborted = app.request(path, { ...init, signal: controller.signal });
    await running;
    controller.abort();
    const response = await aborted;

    expect(response.status).toBe(499);
    expect(await response.text()).toBe('');
    expect(released).toEqual([{ errorCode: 'aborted' }]);
    expect(settled).toEqual([]);
  });
});

describe('[api:ai-app-routes] the OpenAPI', () => {
  it('[api:ai-app-routes] the three routes are POST without Idempotency-Key, with the bodies and previews named, the 409 and the 502 documented', () => {
    const document = createOpenApiDocument();
    const routes = [
      ['/workspaces/{workspaceId}/tasks/{task}/ai/description', 'AiDescriptionPreview', 'AiTaskBody'],
      ['/workspaces/{workspaceId}/tasks/{task}/ai/subtasks', 'AiSubtasksPreview', 'AiTaskBody'],
      ['/workspaces/{workspaceId}/lists/{listId}/ai/filter', 'AiFilterPreview', 'AiFilterBody'],
    ] as const;
    for (const [path, preview, body] of routes) {
      const operation = document.paths?.[path]?.post;
      expect(operation, path).toBeDefined();
      const parameters = JSON.stringify(operation?.parameters ?? []);
      expect(parameters.toLowerCase(), path).not.toContain('idempotency');
      expect(JSON.stringify(operation?.requestBody), path).toContain(`#/components/schemas/${body}`);
      expect(JSON.stringify(operation?.responses?.['200']), path).toContain(`#/components/schemas/${preview}`);
      expect(Object.keys(operation?.responses ?? {})).toEqual(expect.arrayContaining(['200', '401', '403', '404', '409', '422', '499', '502']));
      expect(JSON.stringify(operation?.responses?.['502']), path).toContain('ErrorResponse');
    }
    expect(document.components?.schemas).toHaveProperty('AiFilterPreview');
    expect(JSON.stringify(document.paths)).not.toMatch(/api[-_]?key|apiKey/i);
  });
});
