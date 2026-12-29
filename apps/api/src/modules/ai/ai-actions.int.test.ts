import { catalogModel, costMicros, createAiRuntime, loadSdkModule, readAiEnv, type AiRuntime, type AiRuntimeResolver } from '@physalis/ai';
import {
  ActorId,
  AiDescriptionPreview,
  AiFilterPreview,
  AiSubtasksPreview,
  ErrorResponse,
  ListAiProvidersOutput,
  ListTasksOutput,
  TaskOutput,
  UpdateTaskResponse,
  View,
} from '@physalis/contracts';
import { createCore, type ApiCore } from '@physalis/core';
import { openTestDb, seedSynthetic, TEST_USER_PASSWORD, type SeededWorkspace, type SyntheticTask, type TestDb } from '@physalis/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../app.ts';
import { createClient, loginOverHttp, type ContractClient } from '../../../test-kit/contract-kit.ts';
import { databaseFingerprint } from '../../../test-kit/db-fingerprint.ts';
import { asAiResolver, memoryLogger, movableClock, ORIGIN, TEST_AI, TEST_CONFIG } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';

const clock = movableClock(new Date());
const TODAY = '2026-11-19';
const PHRASE = 'urgent tasks with no assignee';
const SECRET_KEY = `key-${randomUUID()}`;
const SECRET_URL = `http://provider-${randomUUID().slice(0, 8)}.invalid/v1`;

let testDb: TestDb;
let core: ApiCore;
let token: string;
let api: ContractClient;
let aurora: SeededWorkspace;
let breeze: SeededWorkspace;
const tracing = installTracing();

beforeAll(async () => {
  testDb = await openTestDb({ max: 20 });
  core = createCore(testDb.db);
  const app = createApp({ core, ai: TEST_AI, clock, config: TEST_CONFIG, logger: memoryLogger().logger });
  token = await loginOverHttp(app, 'dev@physalis.local', TEST_USER_PASSWORD);
  api = createClient(app, token);
  [aurora, breeze] = (await seedSynthetic(testDb)).workspaces;
});

afterAll(async () => {
  await testDb.dispose();
  await tracing.dispose();
});

beforeEach(async () => {
  await testDb.pool.query('DELETE FROM ai_usage');
  await testDb.pool.query('DELETE FROM ai_budgets');
  tracing.reset();
});

afterEach(async () => {
  for (const workspace of [aurora, breeze]) {
    for (const spaceId of workspace.spaceIds) await core.setSpaceAiPolicy({ workspaceId: workspace.id, actorId: workspace.userActorId }, spaceId, { aiPolicy: 'allowed' }, randomUUID());
  }
});

const base = (workspace: SeededWorkspace = aurora) => `/workspaces/${workspace.id}`;
const ctxOf = (workspace: SeededWorkspace) => ({ workspaceId: workspace.id, actorId: workspace.userActorId });
const openTask = (workspace: SeededWorkspace = aurora): SyntheticTask => {
  const found = workspace.tasks.find((task) => task.parentTaskId === null && !task.archived);
  if (found === undefined) throw new Error('the seed has no open top-level task');
  return found;
};
const subtaskOf = (workspace: SeededWorkspace = aurora): SyntheticTask => {
  const found = workspace.tasks.find((task) => task.parentTaskId !== null && !task.archived);
  if (found === undefined) throw new Error('the seed has no open subtask');
  return found;
};
const listOf = (workspace: SeededWorkspace = aurora): string => workspace.lists[0]?.id ?? '';
const spaceOfList = (workspace: SeededWorkspace, listId: string): string => workspace.lists.find((list) => list.id === listId)?.spaceId ?? '';

const describeUrl = (task: string, workspace: SeededWorkspace = aurora) => `${base(workspace)}/tasks/${task}/ai/description`;
const subtasksUrl = (task: string, workspace: SeededWorkspace = aurora) => `${base(workspace)}/tasks/${task}/ai/subtasks`;
const filterUrl = (listId: string, workspace: SeededWorkspace = aurora) => `${base(workspace)}/lists/${listId}/ai/filter`;
const filterBody = { phrase: PHRASE, today: TODAY };

async function errorOf(response: Response) {
  return ErrorResponse.parse(await response.json()).error;
}

function runtimeWith(
  generate: (options: { abortSignal?: AbortSignal }) => Promise<string>,
  env: Record<string, string> = { AI_PROVIDER: 'fake' },
): { runtime: AiRuntime; calls: () => number } {
  let calls = 0;
  const runtime = createAiRuntime({
    env: readAiEnv(env),
    loadModule: (name) =>
      name === 'ai'
        ? Promise.resolve({
            generateText: async (options: { abortSignal?: AbortSignal }) => {
              calls += 1;
              return { text: await generate(options), usage: { inputTokens: 40, outputTokens: 20 }, finishReason: 'stop' };
            },
          })
        : loadSdkModule(name),
  });
  return { runtime, calls: () => calls };
}

function clientWith(ai: AiRuntime | AiRuntimeResolver, options: { core?: ApiCore; logger?: ReturnType<typeof memoryLogger> } = {}) {
  const logs = options.logger ?? memoryLogger();
  const app = createApp({ core: options.core ?? core, ai: asAiResolver(ai), clock, config: TEST_CONFIG, logger: logs.logger });
  return { app, client: createClient(app, token), logs };
}

async function usageRows() {
  const { rows } = await testDb.pool.query<{
    workspace_id: string;
    provider: string;
    feature: string;
    model: string;
    state: string;
    error_code: string | null;
    cost_micros: string | null;
    input_tokens: number | null;
    output_tokens: number | null;
  }>('SELECT workspace_id, provider, feature, model, state, error_code, cost_micros, input_tokens, output_tokens FROM ai_usage ORDER BY feature, id');
  return rows;
}

async function budgetRows(provider?: string) {
  const { rows } = await testDb.pool.query<{ provider: string; reserved_micros: string; spent_micros: string; in_flight: number; calls: number }>(
    'SELECT provider, reserved_micros, spent_micros, in_flight, calls FROM ai_budgets WHERE ($1::text IS NULL OR provider = $1) ORDER BY provider',
    [provider ?? null],
  );
  return rows.map((row) => ({ provider: row.provider, reserved: Number(row.reserved_micros), spent: Number(row.spent_micros), inFlight: row.in_flight, calls: row.calls }));
}

async function domainFingerprint() {
  const fingerprint = await databaseFingerprint(testDb.pool);
  return Object.fromEntries(Object.entries(fingerprint).filter(([table]) => table !== 'public.ai_usage' && table !== 'public.ai_budgets'));
}

describe('[api:ai-preview-does-not-write] the preview only writes the day’s budget', () => {
  it('[api:ai-preview-does-not-write] the three routes leave all tables equal, except ai_usage and ai_budgets, which gain a settled call from the fake provider', async () => {
    const task = openTask();
    const list = listOf();
    const revision = TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).revision;
    const before = await domainFingerprint();
    const requests = [
      ['task_description', () => api.post(describeUrl(task.id), undefined, {})],
      ['task_subtasks', () => api.post(subtasksUrl(task.ref), undefined, {})],
      ['filter_phrase', () => api.post(filterUrl(list), undefined, filterBody)],
    ] as const;

    for (const [, request] of requests) expect((await request()).status).toBe(200);

    expect(await domainFingerprint()).toEqual(before);
    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).revision).toBe(revision);
    const catalog = catalogModel('fake', 'fake-chat');
    if (catalog === undefined) throw new Error('the catalog has no fake chat');
    const rows = await usageRows();
    expect(rows.map((row) => [row.provider, row.feature, row.model, row.state, row.error_code])).toEqual(
      requests.map(([feature]) => ['fake', feature, 'fake-chat', 'settled', null]).sort(([, a], [, b]) => String(a).localeCompare(String(b))),
    );
    for (const row of rows) {
      expect(row.workspace_id).toBe(aurora.id);
      expect(Number(row.cost_micros)).toBe(costMicros(catalog, { inputTokens: row.input_tokens ?? 0, outputTokens: row.output_tokens ?? 0 }));
    }
    const [budget] = await budgetRows('fake');
    expect(budget).toMatchObject({ reserved: 0, inFlight: 0, calls: 3 });
    expect(budget?.spent).toBe(rows.reduce((sum, row) => sum + Number(row.cost_micros), 0));
    expect(rows.every((row) => row.workspace_id !== breeze.id)).toBe(true);
  });
});

describe('[api:ai-app-local-only-space] the space policy chooses the model', () => {
  it('[api:ai-app-local-only-space] task and list in a local-only space use the local model (in the response and in ai_usage); going back to `allowed` returns to the cloud', async () => {
    const task = openTask();
    const list = listOf();
    const space = spaceOfList(aurora, list);
    expect(spaceOfList(aurora, task.listId)).toBe(space);
    await core.setSpaceAiPolicy(ctxOf(aurora), space, { aiPolicy: 'local_only' }, randomUUID());

    const preview = AiDescriptionPreview.parse(await (await api.post(describeUrl(task.id), undefined, {})).json());
    const subtasks = AiSubtasksPreview.parse(await (await api.post(subtasksUrl(task.id), undefined, {})).json());
    const filter = AiFilterPreview.parse(await (await api.post(filterUrl(list), undefined, filterBody)).json());

    for (const result of [preview, subtasks, filter]) expect([result.provider, result.model]).toEqual(['fake_local', 'fake-local-chat']);
    expect((await usageRows()).map((row) => [row.provider, row.model, row.state])).toEqual(Array.from({ length: 3 }, () => ['fake_local', 'fake-local-chat', 'settled']));
    expect(await budgetRows('fake')).toEqual([]);
    expect(await budgetRows('fake_local')).toMatchObject([{ calls: 3, reserved: 0 }]);

    await core.setSpaceAiPolicy(ctxOf(aurora), space, { aiPolicy: 'allowed' }, randomUUID());
    expect(AiDescriptionPreview.parse(await (await api.post(describeUrl(task.id), undefined, {})).json()).provider).toBe('fake');
  });

  it('[api:ai-app-local-only-space] without a local model and with the cloud configured it is 409 `ai_policy_local_only`, without calling the cloud model and without reserving anything', async () => {
    const task = openTask();
    const list = listOf();
    await core.setSpaceAiPolicy(ctxOf(aurora), spaceOfList(aurora, list), { aiPolicy: 'local_only' }, randomUUID());
    const cloud = runtimeWith(() => Promise.reject(new Error('the cloud cannot be called')));
    const onlyCloud: AiRuntime = { ...cloud.runtime, appModels: { cloud: { provider: 'fake', model: 'fake-chat' }, local: null } };
    const { client } = clientWith(onlyCloud);

    for (const request of [() => client.post(describeUrl(task.id), undefined, {}), () => client.post(subtasksUrl(task.id), undefined, {}), () => client.post(filterUrl(list), undefined, filterBody)]) {
      const response = await request();

      expect(response.status).toBe(409);
      expect(await errorOf(response)).toMatchObject({ code: 'conflict', details: { reason: 'ai_policy_local_only' } });
    }
    expect(cloud.calls()).toBe(0);
    expect(await usageRows()).toEqual([]);
    expect(await budgetRows()).toEqual([]);

    await core.setSpaceAiPolicy(ctxOf(aurora), spaceOfList(aurora, list), { aiPolicy: 'allowed' }, randomUUID());
    expect((await clientWith(runtimeWith(() => Promise.resolve('{"markdown":"Text."}')).runtime).client.post(describeUrl(task.id), undefined, {})).status).toBe(200);
  });
});

describe('[api:ai-app-refusals-and-failures] the budget and the model', () => {
  it('[api:ai-app-refusals-and-failures] the daily cap gives 409 `ai_daily_limit` and too many calls in flight give 409 `ai_too_many_calls`, without calling the model', async () => {
    const task = openTask();
    const model = runtimeWith(() => Promise.resolve('{"markdown":"x"}'));
    const { client } = clientWith(model.runtime);
    const reserve = (estimateMicros: number) =>
      core.reserveAiCall(
        ctxOf(aurora),
        { callId: randomUUID(), provider: 'fake', providerKind: 'cloud', model: 'fake-chat', feature: 'chat', estimateMicros, scopeSpaceIds: [], limitMicros: 5_000_000, maxInFlight: 3, expiresInSeconds: 300 },
        clock.now(),
      );

    await reserve(5_000_000);
    const daily = await client.post(describeUrl(task.id), undefined, {});
    expect(daily.status).toBe(409);
    expect(await errorOf(daily)).toMatchObject({ code: 'conflict', details: { reason: 'ai_daily_limit' } });

    await testDb.pool.query('DELETE FROM ai_usage');
    await testDb.pool.query('DELETE FROM ai_budgets');
    for (let n = 0; n < 3; n += 1) await reserve(1);
    const busy = await client.post(subtasksUrl(task.id), undefined, {});
    expect(busy.status).toBe(409);
    expect(await errorOf(busy)).toMatchObject({ code: 'conflict', details: { reason: 'ai_too_many_calls' } });
    expect(model.calls()).toBe(0);
    expect((await usageRows()).every((row) => row.feature === 'chat')).toBe(true);
  });

  it('[api:ai-app-refusals-and-failures] the provider that goes down gives 502 `provider_unavailable` and the reservation is released with the code; nothing is charged', async () => {
    const task = openTask();
    const { client } = clientWith(runtimeWith(() => Promise.reject(Object.assign(new Error('the provider went down'), { statusCode: 503 }))).runtime);

    const response = await client.post(describeUrl(task.id), undefined, {});

    expect(response.status).toBe(502);
    expect(await errorOf(response)).toMatchObject({ code: 'ai_failed', details: { aiFailure: 'provider_unavailable' } });
    expect((await usageRows()).map((row) => [row.feature, row.state, row.error_code, row.cost_micros])).toEqual([['task_description', 'released', 'provider_unavailable', null]]);
    expect(await budgetRows('fake')).toEqual([{ provider: 'fake', reserved: 0, spent: 0, inFlight: 0, calls: 1 }]);
  });

  it('[api:ai-app-refusals-and-failures] without a model (not even the catalog default, with no cloud provider available) or with the provider without a key is 502 `not_configured`, with no reservation at all', async () => {
    const task = openTask();
    const none = createAiRuntime({ env: readAiEnv({ OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }) });
    const noKey = createAiRuntime({ env: readAiEnv({ AI_APP_MODEL: 'anthropic/claude-haiku-5-5' }) });
    for (const runtime of [none, noKey]) {
      const { client } = clientWith(runtime);

      for (const request of [() => client.post(describeUrl(task.id), undefined, {}), () => client.post(filterUrl(listOf()), undefined, filterBody)]) {
        const response = await request();

        expect(response.status).toBe(502);
        expect(await errorOf(response)).toMatchObject({ code: 'ai_failed', details: { aiFailure: 'not_configured' } });
      }
    }
    expect(await usageRows()).toEqual([]);
    expect(await budgetRows()).toEqual([]);
  });

  it('[api:ai-app-refusals-and-failures] the output out of format gives 502 `invalid_output` with the cost settled: the reservation is not released and nothing is written', async () => {
    const task = openTask();
    const before = await domainFingerprint();
    for (const [route, call] of [
      ['task_description', (client: ContractClient) => client.post(describeUrl(task.id), undefined, {})],
      ['task_subtasks', (client: ContractClient) => client.post(subtasksUrl(task.id), undefined, {})],
      ['filter_phrase', (client: ContractClient) => client.post(filterUrl(listOf()), undefined, filterBody)],
    ] as const) {
      const { client } = clientWith(runtimeWith(() => Promise.resolve('this is not JSON')).runtime);

      const response = await call(client);

      expect(response.status, route).toBe(502);
      expect(await errorOf(response)).toMatchObject({ code: 'ai_failed', details: { aiFailure: 'invalid_output' } });
    }
    const rows = await usageRows();
    expect(rows.map((row) => [row.feature, row.state, row.error_code])).toEqual([
      ['filter_phrase', 'settled', null],
      ['task_description', 'settled', null],
      ['task_subtasks', 'settled', null],
    ]);
    for (const row of rows) expect(Number(row.cost_micros)).toBeGreaterThan(0);
    expect(await budgetRows('fake')).toMatchObject([{ reserved: 0, inFlight: 0, calls: 3 }]);
    expect(await domainFingerprint()).toEqual(before);
  });
});

describe('[api:ai-app-cancel-releases] the client that closes the connection', () => {
  it('[api:ai-app-cancel-releases] with the slow model and the request aborted, the call stops, the reservation goes back to zero (`released`, `aborted`) and nothing is written', async () => {
    const task = openTask();
    let started: () => void = () => undefined;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    let stoppedBySignal = false;
    const slow = runtimeWith(
      ({ abortSignal }) =>
        new Promise<string>((_resolve, reject) => {
          started();
          abortSignal?.addEventListener(
            'abort',
            () => {
              stoppedBySignal = true;
              reject(new Error('aborted'));
            },
            { once: true },
          );
        }),
    );
    const { app } = clientWith(slow.runtime);
    const before = await domainFingerprint();
    const controller = new AbortController();

    const pending = app.request(describeUrl(task.id), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: '{}',
      signal: controller.signal,
    });
    await running;
    const [inFlight] = await budgetRows('fake');
    expect(inFlight?.inFlight).toBe(1);
    expect(inFlight?.reserved).toBeGreaterThan(0);
    controller.abort();
    const response = await pending;

    expect(response.status).toBe(499);
    expect(stoppedBySignal).toBe(true);
    expect((await usageRows()).map((row) => [row.state, row.error_code, row.cost_micros])).toEqual([['released', 'aborted', null]]);
    expect(await budgetRows('fake')).toEqual([{ provider: 'fake', reserved: 0, spent: 0, inFlight: 0, calls: 1 }]);
    expect(await domainFingerprint()).toEqual(before);
  });
});

describe('[api:ai-app-person-only-and-isolation] who can call and what it sees', () => {
  it('[api:ai-app-person-only-and-isolation] the agent actor gets 403 before any reservation, on the three routes', async () => {
    const asAgent: ApiCore = { ...core, resolveActor: () => Promise.resolve(ActorId.parse(aurora.agentActorId)) };
    const { client } = clientWith(TEST_AI, { core: asAgent });

    for (const request of [() => client.post(describeUrl(openTask().id), undefined, {}), () => client.post(subtasksUrl(openTask().id), undefined, {}), () => client.post(filterUrl(listOf()), undefined, filterBody)]) {
      const response = await request();

      expect(response.status).toBe(403);
      expect((await errorOf(response)).code).toBe('forbidden');
    }
    expect(await usageRows()).toEqual([]);
    expect(await budgetRows()).toEqual([]);
  });

  it('[api:ai-app-person-only-and-isolation] the agent’s MCP token and the lack of cookie give 401, and the person’s session does not apply in another workspace', async () => {
    const created = (await core.createConnection(ctxOf(aurora), { name: `Agent ${randomUUID().slice(0, 8)}`, scopes: [], places: [{ kind: 'workspace' }] }, randomUUID(), clock.now())).response;
    if (!('token' in created)) throw new Error('the token was not returned');
    const mcp = created.token;
    const { app } = clientWith(TEST_AI);
    const post = (url: string, headers: Record<string, string>, body: unknown) => app.request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const task = openTask();

    for (const [url, body] of [[describeUrl(task.id), {}], [subtasksUrl(task.id), {}], [filterUrl(listOf()), filterBody]] as const) {
      expect((await post(url, { Authorization: `Bearer ${mcp}` }, body)).status).toBe(401);
      expect((await post(url, { Origin: ORIGIN }, body)).status).toBe(401);
    }
    expect(await usageRows()).toEqual([]);
  });

  it('[api:ai-app-person-only-and-isolation] task and list from another workspace, subtask asking for subtasks and ids that do not exist give 404 or 422, and no ai_usage is born', async () => {
    const own = openTask();
    const foreign = openTask(breeze);
    const foreignList = listOf(breeze);
    const requests: readonly (readonly [string, string, unknown, number, string])[] = [
      ['description with the task from Breeze on the path of Aurora', describeUrl(foreign.id), {}, 404, 'not_found'],
      ['subtasks with the task from Breeze on the path of Aurora', subtasksUrl(foreign.id), {}, 404, 'not_found'],
      ['filter with the list from Breeze on the path of Aurora', filterUrl(foreignList), filterBody, 404, 'not_found'],
      ['description with the task from Aurora on the path from Breeze', describeUrl(own.id, breeze), {}, 404, 'not_found'],
      ['filter with the list from Aurora on the path from Breeze', filterUrl(listOf(), breeze), filterBody, 404, 'not_found'],
      ['task that no longer exists', describeUrl(randomUUID()), {}, 404, 'not_found'],
      ['ref that no longer exists', subtasksUrl('TASK-99999'), {}, 404, 'not_found'],
      ['list that no longer exists', filterUrl(randomUUID()), filterBody, 404, 'not_found'],
      ['workspace the person is not a member of', `/workspaces/${randomUUID()}/tasks/${own.id}/ai/description`, {}, 404, 'not_found'],
      ['subtask asking for subtasks', subtasksUrl(subtaskOf().id), {}, 422, 'validation'],
    ];
    for (const [name, url, body, status, code] of requests) {
      const response = await api.post(url, undefined, body);

      expect(response.status, name).toBe(status);
      expect((await errorOf(response)).code, name).toBe(code);
    }
    expect(await usageRows()).toEqual([]);
    expect(await budgetRows()).toEqual([]);
    expect((await api.post(describeUrl(subtaskOf().id), undefined, {})).status).toBe(200);
  });
});

describe('[api:ai-app-no-content-in-log-and-span] what never leaves the process', () => {
  it('[api:ai-app-no-content-in-log-and-span] title, description, comment, phrase, key and provider address do not appear in log, span, ai_usage or response, nor in a failure that echoes the key', async () => {
    const secrets = { title: `Zephyrus ${randomUUID().slice(0, 8)}`, description: `Quasar ${randomUUID().slice(0, 8)}`, comment: `Nebula ${randomUUID().slice(0, 8)}`, phrase: `Cometa ${randomUUID().slice(0, 8)}` };
    const list = listOf();
    const created = await api.post(`${base()}/tasks`, randomUUID(), { listId: list, title: secrets.title, descriptionMd: secrets.description });
    const taskId = TaskOutput.parse(await created.json()).id;
    expect((await api.post(`${base()}/tasks/${taskId}/comments`, randomUUID(), { bodyMd: secrets.comment })).status).toBe(201);
    const env = { OPENAI_API_KEY: SECRET_KEY, OPENAI_BASE_URL: SECRET_URL, AI_APP_MODEL: 'openai/gpt-6-luna' };
    const echoing = runtimeWith(
      () => Promise.reject(Object.assign(new Error(`401 in ${SECRET_URL} with ${SECRET_KEY}: ${secrets.title} ${secrets.description} ${secrets.comment} ${secrets.phrase}`), { statusCode: 401 })),
      env,
    );
    const logs = memoryLogger();
    const { client } = clientWith(echoing.runtime, { logger: logs });
    tracing.reset();

    const responses = [
      await client.post(describeUrl(taskId), undefined, {}),
      await client.post(subtasksUrl(taskId), undefined, {}),
      await client.post(filterUrl(list), undefined, { phrase: secrets.phrase, today: TODAY }),
    ];

    const bodies = await Promise.all(responses.map((response) => response.text()));
    for (const [index, response] of responses.entries()) {
      expect(response.status).toBe(502);
      expect(JSON.parse(bodies[index] ?? '')).toMatchObject({ error: { code: 'ai_failed', details: { aiFailure: 'provider_auth' } } });
    }
    const everything = [
      ...bodies,
      logs.text(),
      ...tracing.spans().map((span) => tracing.exported(span)),
      JSON.stringify((await testDb.pool.query('SELECT * FROM ai_usage')).rows),
      JSON.stringify((await testDb.pool.query('SELECT * FROM ai_budgets')).rows),
    ].join('\n');
    for (const secret of [...Object.values(secrets), SECRET_KEY, SECRET_URL, 'provider-']) expect(everything).not.toContain(secret);
    expect(logs.parsed()).toContainEqual(expect.objectContaining({ action: 'description', provider: 'openai', ai_failure: 'provider_auth' }));
    expect(tracing.spansNamed('ai.generate').length).toBe(3);
    expect((await usageRows()).map((row) => [row.provider, row.state, row.error_code])).toEqual(Array.from({ length: 3 }, () => ['openai', 'released', 'provider_auth']));
  });
});

describe('[api:ai-app-result-accepted-by-routes] what the preview returns is accepted without adjustment by what already exists', () => {
  it('[api:ai-app-result-accepted-by-routes] the description goes in the task’s PATCH with the revision, and only then exists', async () => {
    const task = openTask();
    const current = TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json());
    const preview = AiDescriptionPreview.parse(await (await api.post(describeUrl(task.id), undefined, {})).json());
    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).descriptionMd).toBe(current.descriptionMd);

    const accepted = await api.patch(`${base()}/tasks/${task.id}`, randomUUID(), { expectedRevision: current.revision, changes: { descriptionMd: preview.markdown } });

    expect(accepted.status).toBe(200);
    expect(UpdateTaskResponse.parse(await accepted.json()).revision).toBe(current.revision + 1);
    expect(TaskOutput.parse(await (await api.get(`${base()}/tasks/${task.id}`)).json()).descriptionMd).toBe(preview.markdown);
  });

  it('[api:ai-app-result-accepted-by-routes] no subtask is born in the preview; each title goes in the POST /tasks with `parentTaskId`, and the second preview does not repeat the created ones', async () => {
    const task = openTask();
    const subtasksOf = async () => {
      const response = await api.get(`${base()}/tasks/${task.id}/subtasks`);
      expect(response.status).toBe(200);
      return JSON.stringify(await response.json());
    };
    const before = await subtasksOf();

    const preview = AiSubtasksPreview.parse(await (await api.post(subtasksUrl(task.id), undefined, {})).json());

    expect(preview.titles.length).toBeGreaterThanOrEqual(3);
    expect(await subtasksOf()).toBe(before);
    for (const title of preview.titles) {
      const created = await api.post(`${base()}/tasks`, randomUUID(), { listId: task.listId, title, parentTaskId: task.id });
      expect(created.status, title).toBe(201);
      expect(TaskOutput.parse(await created.json())).toMatchObject({ title, parentTaskId: task.id });
    }
    const again = AiSubtasksPreview.parse(await (await api.post(subtasksUrl(task.id), undefined, {})).json());
    const taken = new Set(preview.titles.map((title) => title.toLocaleLowerCase('en')));
    for (const title of again.titles) expect(taken.has(title.toLocaleLowerCase('en'))).toBe(false);
  });

  it('[api:ai-app-result-accepted-by-routes] the filter filters on the server (GET with `filter`) and is accepted as the filter of a saved view', async () => {
    const list = listOf();
    const preview = AiFilterPreview.parse(await (await api.post(filterUrl(list), undefined, filterBody)).json());
    const filter = preview.filter;
    if (filter === null) throw new Error('the example phrase should produce a filter');

    const listed = await api.get(`${base()}/lists/${list}/tasks?filter=${encodeURIComponent(JSON.stringify(filter))}&today=${TODAY}&showClosed=true`);

    expect(listed.status).toBe(200);
    ListTasksOutput.parse(await listed.json());
    const options = { version: 1, sort: 'manual', groupBy: 'status', columns: ['priority', 'due'], priorities: [], types: [], showClosed: true, tagIds: [], cardFieldIds: [], query: '', filter };
    const created = await api.post(`${base()}/lists/${list}/views`, randomUUID(), { kind: 'list', name: 'Urgent with no assignee', options });
    expect(created.status).toBe(201);
    expect(View.parse(await created.json()).options.filter).toEqual(filter);
    const saved = await api.put(`${base()}/lists/${list}/origin-views`, randomUUID(), { kind: 'list', expectedRevision: null, options });
    expect(saved.status).toBe(200);
    expect(View.parse(await saved.json()).options.filter).toEqual(filter);
  });
});

describe('[api:ai-providers-profile-locale] providers list and description preview follow the user profile locale', () => {
  it('[api:ai-providers-profile-locale] returns provider descriptions and task description preview in the profile locale (en and pt-BR)', async () => {
    const task = openTask();
    const readProviders = async () => ListAiProvidersOutput.parse(await (await api.get(`${base()}/ai/providers`)).json());
    const readDescription = async () => AiDescriptionPreview.parse(await (await api.post(describeUrl(task.id), undefined, {})).json()).markdown;

    try {
      expect((await api.patch('/me', randomUUID(), { locale: 'pt-BR' })).status).toBe(200);
      const ptProviders = await readProviders();
      expect(ptProviders.providers.find((provider) => provider.id === 'fake')?.models.find((model) => model.id === 'fake-chat')?.description).toBe('Respostas fixas, sem chamar nenhum serviço');
      const ptDescription = await readDescription();
      expect(ptDescription).toContain('**O que fazer**');
      expect(ptDescription).toContain('**Pronto quando**');

      expect((await api.patch('/me', randomUUID(), { locale: 'en' })).status).toBe(200);
      const enProviders = await readProviders();
      expect(enProviders.providers.find((provider) => provider.id === 'fake')?.models.find((model) => model.id === 'fake-chat')?.description).toBe('Fixed replies, without calling any service');
      const enDescription = await readDescription();
      expect(enDescription).toContain('**What to do**');
      expect(enDescription).toContain('**Done when**');
    } finally {
      await api.patch('/me', randomUUID(), { locale: 'en' });
    }
  });
});
