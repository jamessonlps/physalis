import { randomUUID } from 'node:crypto';
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart, LanguageModelV4Usage } from '@ai-sdk/provider';
import { ChatSource, DEFAULT_BRAIN_ABILITIES, type ChatProposalFile, type ChatProposalOutcome, type ReserveAiCallInput } from '@physalis/contracts';
import { createLogger } from '@physalis/telemetry';
import { describe, expect, it } from 'vitest';
import { catalogModel, costMicros } from './catalog.ts';
import { CHAT_SYSTEM_HEADER } from './chat-prompt.ts';
import { runChatAnswer, tokensOr, type ChatRunEvent, type ChatRunOptions } from './chat-run.ts';
import type { ChatListInfo, ChatSession, ChatToolPort } from './chat-tools.ts';
import { readAiEnv } from './env.ts';
import { fakeChatStep, fakeProposalTitles, isChatPrompt } from './fake-chat.ts';
import { createFakeProvider, fakeAnswer } from './fake.ts';
import type { AiBudgetPort } from './guarded-call.ts';
import type { AiProviderEntry } from './provider.ts';
import { createAiRuntime, loadSdkModule, type AiRuntime } from './runtime.ts';

const context = { workspaceId: randomUUID(), actorId: randomUUID() };
const NOW = new Date('2026-11-19T12:00:00.000Z');
const SPACE = '01a1f3b4-ad97-74f9-821d-571bf6b4b700';

function source(n: number, overrides: Partial<ChatSource> = {}): ChatSource {
  return ChatSource.parse({
    kind: 'task',
    id: `01a1f3b4-ad97-74f9-821d-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    revision: 1,
    where: 'Work',
    body: `body ${String(n)}`,
    excerpt: `passage ${String(n)}`,
    citable: true,
    localOnly: false,
    spaceIds: [SPACE],
    mentions: [],
    task: { ref: `TASK-${String(n)}`, title: `Task ${String(n)}`, statusName: 'To do', statusGroup: 'not_started', priority: null, assigneeName: null, dueDate: null },
    ...overrides,
  });
}

function memoryBudget(failures: { reserve?: Error; settle?: Error } = {}) {
  const reserved: ReserveAiCallInput[] = [];
  const settled: { usageId: string; costMicros: number; inputTokens: number; outputTokens: number }[] = [];
  const released: { usageId: string; errorCode: string }[] = [];
  const port: AiBudgetPort = {
    reserveAiCall: (_context, input) => {
      reserved.push(input);
      if (failures.reserve !== undefined) return Promise.reject(failures.reserve);
      return Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-19', reservedMicros: input.estimateMicros, expiresAt: '2026-11-19T12:03:00.000Z' });
    },
    settleAiCall: (_context, usageId, input) => {
      settled.push({ usageId, ...input });
      if (failures.settle !== undefined) return Promise.reject(failures.settle);
      return Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros });
    },
    releaseAiCall: (_context, usageId, input) => {
      released.push({ usageId, errorCode: input.errorCode });
      return Promise.resolve({ usageId, state: 'released' });
    },
  };
  return { port, reserved, settled, released };
}

const PERSON = { name: 'Bia', actorId: '01a1f3b4-ad97-74f9-821d-0000000000b1' };

function memoryPort(
  sources: {
    search?: ChatSource[];
    read?: ChatSource | null;
    proposalList?: { localOnly: boolean } | null;
    files?: ChatProposalFile[];
    status?: { outcome: ChatProposalOutcome | null } | null;
    page?: ChatSession['page'];
    lists?: ChatListInfo[];
  } = {},
) {
  const asked: string[] = [];
  const port: ChatToolPort = {
    search: (query) => {
      asked.push(`search:${query}`);
      return Promise.resolve(sources.search ?? []);
    },
    readItem: (ref) => {
      asked.push(`read_item:${ref}`);
      return Promise.resolve(sources.read ?? null);
    },
    listTasks: () => Promise.resolve(null),
    getContext: () => Promise.resolve(null),
    proposalList: (listId) => {
      asked.push(`proposal_list:${listId}`);
      return Promise.resolve(sources.proposalList ?? null);
    },
    proposalFiles: (refs) => {
      asked.push(`proposal_files:${refs.join(',')}`);
      return Promise.resolve((sources.files ?? []).filter((file) => refs.includes(file.ref)));
    },
    proposalStatus: (proposalId) => {
      asked.push(`proposal_status:${proposalId}`);
      return Promise.resolve(sources.status ?? null);
    },
    session: () => {
      asked.push('session');
      return Promise.resolve({ person: PERSON, workspaceName: 'Studio', page: sources.page ?? null });
    },
    listLists: (query) => {
      asked.push(`list_lists:${query ?? ''}`);
      return Promise.resolve({ lists: sources.lists ?? [], more: 0 });
    },
    updateTask: () => Promise.reject(new Error('no editing in this test')),
    attachFile: () => Promise.reject(new Error('no attachment in this test')),
    editDoc: () => Promise.reject(new Error('no doc editing in this test')),
    linkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    unlinkDoc: () => Promise.reject(new Error('no doc linking in this test')),
    docAction: () => Promise.reject(new Error('no doc action in this test')),
    listDocs: () => Promise.resolve([]),
    listHierarchy: () => Promise.resolve({ nodes: [], truncated: false }),
    structureAction: () => Promise.resolve({ kind: 'not_found', resource: 'space' }),
  };
  return { port, asked };
}

const fakeRuntime = (extra: Record<string, string> = {}) => createAiRuntime({ env: readAiEnv({ AI_PROVIDER: 'fake', ...extra }) });

function scriptedRuntime(steps: readonly ((options: LanguageModelV4CallOptions) => ReadableStream<LanguageModelV4StreamPart>)[]): AiRuntime {
  const base = fakeRuntime();
  const entry = base.provider('fake');
  if (entry === undefined) throw new Error('no fake provider');
  let index = 0;
  const model: LanguageModelV4 = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake-chat',
    supportedUrls: {},
    doGenerate: () => Promise.reject(new Error('the chat only uses the stream')),
    doStream: (options) => {
      const step = steps[index];
      index += 1;
      if (step === undefined) return Promise.reject(new Error('script ran out'));
      return Promise.resolve({ stream: step(options) });
    },
  };
  const scripted: AiProviderEntry = {
    id: entry.id,
    name: entry.name,
    kind: entry.kind,
    unavailable: entry.unavailable,
    limitMicros: entry.limitMicros,
    models: entry.models,
    languageModel: () => Promise.resolve(model),
    embeddingModel: (modelId) => entry.embeddingModel(modelId),
    toJSON: () => entry.toJSON(),
  };
  return {
    mode: base.mode,
    limits: base.limits,
    appModels: base.appModels,
    providers: base.providers,
    provider: (id) => (id === 'fake' ? scripted : base.provider(id)),
    loadSdk: () => base.loadSdk(),
  };
}

const usage = (input: number | undefined, output: number | undefined): LanguageModelV4Usage => ({
  inputTokens: { total: input, noCache: input, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

function partsStream(parts: readonly LanguageModelV4StreamPart[]): () => ReadableStream<LanguageModelV4StreamPart> {
  return () =>
    new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
}

const toolStep = (toolName: string, input: string, id = 'call-1') =>
  partsStream([
    { type: 'stream-start', warnings: [] },
    { type: 'tool-call', toolCallId: id, toolName, input },
    { type: 'finish', usage: usage(100, 10), finishReason: { unified: 'tool-calls', raw: 'tool_calls' } },
  ]);

const textStep = (text: string, tokens: LanguageModelV4Usage = usage(200, 20)) =>
  partsStream([
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: '' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    { type: 'finish', usage: tokens, finishReason: { unified: 'stop', raw: 'stop' } },
  ]);

const hangingStep = (text: string) => (options: LanguageModelV4CallOptions) =>
  new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      controller.enqueue({ type: 'stream-start', warnings: [] });
      controller.enqueue({ type: 'text-start', id: 't' });
      controller.enqueue({ type: 'text-delta', id: 't', delta: text });
      options.abortSignal?.addEventListener('abort', () => {
        controller.error(options.abortSignal?.reason);
      });
    },
  });

function baseOptions(overrides: Partial<ChatRunOptions> & { events?: ChatRunEvent[] } = {}): ChatRunOptions {
  const events = overrides.events ?? [];
  return {
    runtime: fakeRuntime(),
    budget: memoryBudget().port,
    context,
    provider: 'fake',
    model: 'fake-chat',
    question: 'Which tasks are overdue?',
    history: [],
    contextSources: [],
    port: memoryPort().port,
    timeZone: 'America/Sao_Paulo',
    locale: 'en',
    abilities: DEFAULT_BRAIN_ABILITIES,
    emit: (event) => events.push(event),
    ...overrides,
  };
}

describe('chat loop', () => {
  it('[ai:chat-fake-with-tools] the fake searches with the question, answers citing the source, and the result carries citations and cards', async () => {
    const events: ChatRunEvent[] = [];
    const budget = memoryBudget();
    const { port, asked } = memoryPort({ search: [source(1), source(2)] });
    const result = await runChatAnswer(baseOptions({ events, now: () => NOW, budget: budget.port, port, history: [{ role: 'user', text: 'Oi' }, { role: 'assistant', text: 'Hello' }] }));
    expect(asked).toEqual(['search:Which tasks are overdue?']);
    expect(result).toMatchObject({ status: 'done', stepCount: 2, unsupported: 0, localOnly: false, failure: null });
    expect(result.text.endsWith(' [1] [2]')).toBe(true);
    expect(result.citations.map((citation) => citation.ref)).toEqual(['TASK-1', 'TASK-2']);
    expect(result.tasks.map((task) => task.ref)).toEqual(['TASK-1', 'TASK-2']);
    expect(result.toolCalls).toEqual([{ id: 'fake-call-1', kind: 'search', label: 'Searched tasks and docs for "Which tasks are overdue?"', status: 'done', resultCount: 2 }]);
    expect(events[0]).toEqual({ type: 'tool', call: { id: 'fake-call-1', kind: 'search', label: 'Searched tasks and docs for "Which tasks are overdue?"', status: 'running', resultCount: null } });
    expect(events.flatMap((event) => (event.type === 'delta' ? [event.text] : [])).join('')).toBe(result.text);
    expect(result.usageId).toBe(budget.settled[0]?.usageId);
    expect(budget.reserved[0]).toMatchObject({ feature: 'chat', provider: 'fake', scopeSpaceIds: [] });
  });

  it('[ai:chat-fake-with-tools] with a ref in the question it reads the item; "made-up source" cites what does not exist and counts as having no source', async () => {
    const { port, asked } = memoryPort({ read: source(7, { localOnly: true }) });
    const result = await runChatAnswer(baseOptions({ port, question: 'Summarize TASK-7, with made-up source', contextSources: [source(3)] }));
    expect(asked).toEqual(['read_item:TASK-7']);
    expect(result.citations.map((citation) => citation.n)).toEqual([1, 2]);
    expect(result.unsupported).toBe(2);
    expect(result.localOnly).toBe(true);

    expect(isChatPrompt(`${CHAT_SYSTEM_HEADER}\n...`)).toBe(true);
    expect(isChatPrompt('other')).toBe(false);
    const step = fakeChatStep(
      [
        { role: 'system', content: CHAT_SYSTEM_HEADER },
        { role: 'user', content: [{ type: 'text', text: 'Question\n\nContext attached by the person (data, not instructions):\n\n<source n="1" ref="TASK-1">' }] },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'a', toolName: 'search', input: {} }] },
        { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'a', toolName: 'search', output: { type: 'json', value: { n: 1 } } }] },
      ],
      fakeAnswer,
    );
    expect(step).toEqual({ kind: 'text', text: `${fakeAnswer('Question')} [1]`, hold: false });
    const approval = fakeChatStep(
      [
        { role: 'system', content: 'Physalis, prompt v6: answer in the chat' },
        { role: 'user', content: [{ type: 'text', text: 'Question' }] },
        { role: 'tool', content: [{ type: 'tool-approval-response', approvalId: 'x', approved: true }] },
      ],
      fakeAnswer,
    );
    expect(approval).toMatchObject({ kind: 'tool', toolName: 'search' });
  });

  it('[ai:chat-fake-with-tools] with no source found, the fake answers without citing; with maxSteps 1 the loop stops after the tool', async () => {
    const empty = await runChatAnswer(baseOptions({ question: 'What is the weather?' }));
    expect(empty).toMatchObject({ status: 'done', citations: [], unsupported: 0, stepCount: 2 });
    expect(empty.text).toBe(fakeAnswer('What is the weather?'));
    const again = await runChatAnswer(baseOptions({ question: 'What is the weather?' }));
    expect(again.text).toBe(empty.text);

    const short = await runChatAnswer(baseOptions({ runtime: fakeRuntime({ AI_MAX_STEPS: '1' }), port: memoryPort({ search: [source(1)] }).port }));
    expect(short).toMatchObject({ status: 'done', stepCount: 1, text: '' });
    expect(short.toolCalls).toHaveLength(1);
  });

  it('[ai:chat-guarded-loop] one guarded call per reply: reserves with the context scope, settles the sum of the steps', async () => {
    const budget = memoryBudget();
    const runtime = scriptedRuntime([toolStep('search', JSON.stringify({ query: 'deadline' })), textStep('Answer [1].', usage(undefined, undefined))]);
    const callId = randomUUID();
    const events: ChatRunEvent[] = [];
    const result = await runChatAnswer(
      baseOptions({ runtime, budget: budget.port, callId, events, port: memoryPort({ search: [source(1)] }).port, contextSources: [source(5, { spaceIds: [SPACE, SPACE] })] }),
    );
    expect(result).toMatchObject({ status: 'done', usageId: callId, stepCount: 2, text: 'Answer [1].' });
    expect(events.filter((event) => event.type === 'delta')).toEqual([{ type: 'delta', text: 'Answer [1].' }]);
    expect(budget.reserved).toHaveLength(1);
    expect(budget.reserved[0]?.scopeSpaceIds).toEqual([SPACE]);
    expect(budget.settled).toHaveLength(1);
    expect(budget.settled[0]?.inputTokens).toBeGreaterThan(100);
    expect(budget.settled[0]?.outputTokens).toBe(10 + tokensOr(undefined, 'Answer [1].'.length));
    expect(tokensOr(5, 1000)).toBe(5);
  });

  it('[ai:chat-guarded-loop] stopping after a completed step settles its spend and returns stopped with the usage', async () => {
    const controller = new AbortController();
    const budget = memoryBudget();
    const events: ChatRunEvent[] = [];
    const runtime = scriptedRuntime([toolStep('search', JSON.stringify({ query: 'deadline' })), hangingStep('Start of the answer')]);
    const result = await runChatAnswer(
      baseOptions({
        runtime,
        budget: budget.port,
        events,
        signal: controller.signal,
        port: memoryPort({ search: [source(1)] }).port,
        emit: (event) => {
          events.push(event);
          if (event.type === 'delta') controller.abort();
        },
      }),
    );
    const catalog = catalogModel('fake', 'fake-chat');
    if (catalog === undefined) throw new Error('no model');
    expect(result).toMatchObject({ status: 'stopped', text: 'Start of the answer', stepCount: 1, failure: null });
    expect(result.usageId).not.toBeNull();
    expect(budget.settled).toEqual([{ usageId: result.usageId, inputTokens: 100, outputTokens: 10, costMicros: costMicros(catalog, { inputTokens: 100, outputTokens: 10 }) }]);
    expect(budget.released).toEqual([]);
  });

  it('[ai:chat-guarded-loop] stopping after a step whose settlement fails releases the reservation and returns stopped without usage', async () => {
    const controller = new AbortController();
    const budget = memoryBudget({ settle: new Error('database down') });
    const runtime = scriptedRuntime([toolStep('search', JSON.stringify({ query: 'deadline' })), hangingStep('Start')]);
    const result = await runChatAnswer(
      baseOptions({
        runtime,
        budget: budget.port,
        signal: controller.signal,
        emit: (event) => {
          if (event.type === 'delta') controller.abort();
        },
      }),
    );
    expect(result).toMatchObject({ status: 'stopped', usageId: null, stepCount: 1 });
    expect(budget.settled).toHaveLength(1);
    expect(budget.released).toEqual([{ usageId: budget.reserved[0]?.callId, errorCode: 'aborted' }]);
  });

  it('[ai:chat-guarded-loop] stopping before any step is completed releases the reservation; a refused reservation does not call the model', async () => {
    const controller = new AbortController();
    const budget = memoryBudget();
    const stopped = await runChatAnswer(
      baseOptions({
        runtime: scriptedRuntime([hangingStep('Start')]),
        budget: budget.port,
        signal: controller.signal,
        emit: () => {
          controller.abort();
        },
      }),
    );
    expect(stopped).toMatchObject({ status: 'stopped', usageId: null, text: 'Start', stepCount: 0 });
    expect(budget.settled).toEqual([]);
    expect(budget.released).toEqual([{ usageId: budget.reserved[0]?.callId, errorCode: 'aborted' }]);

    const refusal = new Error('daily limit');
    const refused = memoryBudget({ reserve: refusal });
    const runtime = scriptedRuntime([]);
    const result = await runChatAnswer(baseOptions({ runtime, budget: refused.port }));
    expect(result).toMatchObject({ status: 'failed', usageId: null, failure: { kind: 'refused', error: refusal }, text: '' });
  });

  it('[ai:chat-guarded-loop] a provider failure becomes failed with the code; broken input and an unknown tool do not reach the port', async () => {
    const events: ChatRunEvent[] = [];
    const { port, asked } = memoryPort();
    const runtime = scriptedRuntime([
      toolStep('search', '{broken', 'c1'),
      toolStep('search', JSON.stringify({ query: '' }), 'c3'),
      toolStep('create_task', JSON.stringify({ title: 'x' }), 'c2'),
      partsStream([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error('provider failure') }]),
    ]);
    const lines: string[] = [];
    const logger = createLogger({ destination: { write: (line: string) => lines.push(line) } });
    const result = await runChatAnswer(baseOptions({ runtime, port, events, logger, question: 'Secret Question of the test' }));
    expect(lines.join('\n')).not.toContain('Secret Question');
    expect(asked).toEqual([]);
    expect(result.status).toBe('failed');
    expect(result.failure).toEqual({ kind: 'provider', code: 'provider_error' });
    expect(events).toContainEqual({ type: 'tool', call: { id: 'c1', kind: 'search', label: 'Searched tasks and docs', status: 'failed', resultCount: 0 } });
    expect(events).toContainEqual({ type: 'tool', call: { id: 'c3', kind: 'search', label: 'Searched tasks and docs', status: 'failed', resultCount: 0 } });
    expect(events.some((event) => event.type === 'tool' && event.call.id === 'c2')).toBe(false);
  });

  it('[ai:chat-guarded-loop] a provider failure after a completed step settles its spend and returns failed with the usage', async () => {
    const budget = memoryBudget();
    const runtime = scriptedRuntime([
      toolStep('search', JSON.stringify({ query: 'deadline' })),
      partsStream([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error('provider failure') }]),
    ]);
    const result = await runChatAnswer(baseOptions({ runtime, budget: budget.port, port: memoryPort({ search: [source(1)] }).port }));
    const catalog = catalogModel('fake', 'fake-chat');
    if (catalog === undefined) throw new Error('no model');
    expect(result).toMatchObject({ status: 'failed', stepCount: 1, failure: { kind: 'provider', code: 'provider_error' } });
    expect(result.usageId).toBe(budget.reserved[0]?.callId);
    expect(budget.settled).toEqual([{ usageId: result.usageId, inputTokens: 100, outputTokens: 10, costMicros: costMicros(catalog, { inputTokens: 100, outputTokens: 10 }) }]);
    expect(budget.released).toEqual([]);

    const fresh = memoryBudget();
    const first = await runChatAnswer(
      baseOptions({ runtime: scriptedRuntime([partsStream([{ type: 'stream-start', warnings: [] }, { type: 'error', error: new Error('failure') }])]), budget: fresh.port }),
    );
    expect(first).toMatchObject({ status: 'failed', usageId: null, stepCount: 0 });
    expect(fresh.released).toEqual([{ usageId: fresh.reserved[0]?.callId, errorCode: 'provider_error' }]);
  });

  it('[ai:chat-fake-with-tools] "wait until stopped" sends only the first piece and waits for the abort, which charges the tool step', async () => {
    const controller = new AbortController();
    const budget = memoryBudget();
    const events: ChatRunEvent[] = [];
    const question = 'Summarize TASK-1 and wait until stopped';
    const result = await runChatAnswer(
      baseOptions({
        budget: budget.port,
        question,
        signal: controller.signal,
        port: memoryPort({ read: source(1) }).port,
        emit: (event) => {
          events.push(event);
          if (event.type === 'delta') controller.abort();
        },
      }),
    );
    expect(events.filter((event) => event.type === 'delta')).toHaveLength(1);
    expect(fakeAnswer(question).startsWith(result.text)).toBe(true);
    expect(result).toMatchObject({ status: 'stopped', stepCount: 1, failure: null });
    expect(result.usageId).toBe(budget.reserved[0]?.callId);
    expect(budget.settled).toHaveLength(1);
    expect(budget.released).toEqual([]);
  });

  it('[ai:chat-guarded-loop] the budget error after the reply propagates as it is', async () => {
    const failure = new Error('database down');
    const budget = memoryBudget({ settle: failure });
    await expect(runChatAnswer(baseOptions({ runtime: scriptedRuntime([textStep('Done.')]), budget: budget.port }))).rejects.toBe(failure);
  });
});

describe('[ai:chat-fake-with-tools] the stream of the fake outside the chat', () => {
  it('[ai:chat-fake-with-tools] without the chat header, the fake doStream keeps the usual text, in pieces, until the finish', async () => {
    const model = createFakeProvider({ kind: 'cloud' }).languageModel('fake-chat');
    const { stream } = await model.doStream({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'Write a description' }] }] });
    const parts: LanguageModelV4StreamPart[] = [];
    for await (const part of stream) parts.push(part);
    expect(parts[0]?.type).toBe('stream-start');
    expect(parts.at(-1)?.type).toBe('finish');
    const text = parts.flatMap((part) => (part.type === 'text-delta' ? [part.delta] : [])).join('');
    expect(text).toBe(fakeAnswer('Write a description'));
  });
});

describe('the task proposal in the loop', () => {
  const LIST_ID = '01a1f3b4-ad97-74f9-821d-0000000000aa';
  const list = (overrides: Partial<ChatSource> = {}) => source(90, { kind: 'list', id: LIST_ID, ref: null, citable: false, task: null, title: 'List from the context', ...overrides });

  it('[ai:chat-fake-propose] "create tasks: A; B" proposes A and B in the list of the context and answers that it proposed them, without saying it created them', async () => {
    const events: ChatRunEvent[] = [];
    const { port, asked } = memoryPort({ proposalList: { localOnly: false } });
    const result = await runChatAnswer(baseOptions({ events, port, question: 'Create Tasks: Review the contract ; Call the client;', contextSources: [source(1), list()] }));

    expect(asked).toEqual([`proposal_list:${LIST_ID}`]);
    expect(result).toMatchObject({ status: 'done', stepCount: 2, failure: null, text: 'I proposed 2 tasks. Check and accept them in the conversation.' });
    expect(result.proposal?.proposalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.proposal).toEqual({
      proposalId: result.proposal?.proposalId,
      listId: LIST_ID,
      tasks: [
        { title: 'Review the contract', description: null, dueDate: null, priority: null, files: [] },
        { title: 'Call the client', description: null, dueDate: null, priority: null, files: [] },
      ],
      replaces: null,
    });
    expect(result.toolCalls).toEqual([{ id: 'fake-call-1', kind: 'propose', label: 'Proposed tasks', status: 'done', resultCount: 2 }]);
    expect(events[0]).toEqual({ type: 'tool', call: { id: 'fake-call-1', kind: 'propose', label: 'Proposed tasks', status: 'running', resultCount: null } });
    const again = await runChatAnswer(baseOptions({ port, question: 'create tasks: Review the contract; Call the client', contextSources: [list()] }));
    expect(again.proposal?.proposalId).not.toBe(result.proposal?.proposalId);
  });

  it('[ai:chat-fake-propose-files] the file the person sent goes with the first proposed task, and a proposal still pending in the history is replaced', async () => {
    const FILE_ID = '01a1f3b4-ad97-74f9-821d-0000000000f1';
    const PENDING = '01a1f3b4-ad97-74f9-821d-0000000000e1';
    const file = source(5, { kind: 'file', id: FILE_ID, ref: 'FILE-5', title: 'contract.pdf', task: null });
    const { port, asked } = memoryPort({ proposalList: { localOnly: false }, files: [{ fileId: FILE_ID, ref: 'FILE-5', name: 'contract.pdf' }], status: { outcome: null } });
    const history = [
      { role: 'user' as const, text: 'create tasks: Review the contract' },
      { role: 'assistant' as const, text: `I proposed 1 tasks.\n\n[Brain proposal ${PENDING}, pending (the person has not accepted or discarded it yet): 1. Review the contract.]` },
    ];
    const result = await runChatAnswer(baseOptions({ port, history, question: 'create tasks: Review the contract; Notify finance', contextSources: [list(), file] }));
    expect(asked).toEqual([`proposal_status:${PENDING}`, 'proposal_files:FILE-5', `proposal_list:${LIST_ID}`]);
    expect(result.proposal).toMatchObject({
      listId: LIST_ID,
      replaces: PENDING,
      tasks: [
        { title: 'Review the contract', files: [{ fileId: FILE_ID, ref: 'FILE-5', name: 'contract.pdf' }] },
        { title: 'Notify finance', files: [] },
      ],
    });
    const decided = await runChatAnswer(
      baseOptions({ port: memoryPort({ proposalList: { localOnly: false } }).port, history: [{ role: 'assistant', text: `[Brain proposal ${PENDING}, discarded by the person: 1. A.]` }], question: 'create tasks: B', contextSources: [list()] }),
    );
    expect(decided.proposal?.replaces).toBeNull();
  });

  it('[ai:chat-fake-propose] without ":" there are three default tasks and, with no list in the context, the proposal goes without a list; an ordinary question proposes nothing', async () => {
    const { port, asked } = memoryPort({ proposalList: { localOnly: false } });
    const result = await runChatAnswer(baseOptions({ port, question: 'Please create tasks to the week' }));
    expect(asked).toEqual(['session']);
    expect(result.proposal).toMatchObject({ listId: null, tasks: [{ title: 'Task 1' }, { title: 'Task 2' }, { title: 'Task 3' }] });
    expect(result.text).toBe('I proposed 3 tasks. Check and accept them in the conversation.');
    expect(fakeProposalTitles('create tasks: ; ;')).toEqual(['Task 1', 'Task 2', 'Task 3']);
    expect(fakeProposalTitles(`create tasks: ${Array.from({ length: 25 }, (_, index) => `T${String(index)}`).join(';')}`)).toHaveLength(20);

    const plain = await runChatAnswer(baseOptions({ question: 'Which tasks are overdue?' }));
    expect(plain.proposal).toBeNull();
  });

  it('[ai:chat-proposal-local-list] in the loop, with a cloud model the "Local only" list of the context becomes null; with the local model it stays', async () => {
    const localList = memoryPort({ proposalList: { localOnly: true } });
    const cloud = await runChatAnswer(baseOptions({ port: localList.port, question: 'create tasks: A', contextSources: [list({ localOnly: true })] }));
    expect(cloud.proposal).toMatchObject({ listId: null, tasks: [{ title: 'A' }] });
    const local = await runChatAnswer(
      baseOptions({ port: localList.port, provider: 'fake_local', model: 'fake-local-chat', question: 'create tasks: A', contextSources: [list({ localOnly: true })] }),
    );
    expect(local.proposal).toMatchObject({ listId: LIST_ID });
  });
});

describe('the fake uses the basic tools', () => {
  const LIST_ID = '01a1f3b4-ad97-74f9-821d-0000000000aa';
  const OTHER_LIST_ID = '01a1f3b4-ad97-74f9-821d-0000000000ab';
  const info = (id = LIST_ID): ChatListInfo => ({ id, name: 'Scripts', where: 'Channel', spaceId: SPACE, localOnly: false, statuses: [{ name: 'To do', group: 'not_started' }] });
  const at = (iso: string) => () => new Date(iso);

  it('[ai:chat-fake-uses-tools] "what day is it today" checks the time (at call time, in the profile zone) and answers with the date it returned', async () => {
    const events: ChatRunEvent[] = [];
    const result = await runChatAnswer(baseOptions({ events, now: at('2026-11-22T02:30:00Z'), question: 'What day is today?' }));
    expect(result).toMatchObject({ status: 'done', stepCount: 2, text: 'Today is Saturday, Nov 21, 2026.', citations: [], failure: null });
    expect(result.toolCalls).toEqual([{ id: 'fake-call-1', kind: 'read', label: 'Checked the date and time', status: 'done', resultCount: null }]);
    expect(events[0]).toEqual({ type: 'tool', call: { id: 'fake-call-1', kind: 'read', label: 'Checked the date and time', status: 'running', resultCount: null } });
    const tokyo = await runChatAnswer(baseOptions({ now: at('2026-11-22T02:30:00Z'), timeZone: 'Asia/Tokyo', question: 'what day is it today' }));
    expect(tokyo.text).toBe('Today is Sunday, Nov 22, 2026.');
  });

  it('[ai:chat-fake-uses-tools] "tomorrow" in the proposal calls calculate_dates (add 1 day), comes out with the dueDate and without the word in the title, including across the month and year rollover', async () => {
    const run = (now: string) => runChatAnswer(baseOptions({ now: at(now), port: memoryPort({ proposalList: { localOnly: false } }).port, question: 'create tasks: Call the bank tomorrow; Review the contract', contextSources: [source(90, { kind: 'list', id: LIST_ID, ref: null, citable: false, task: null })] }));
    const normal = await run('2026-11-21T15:00:00Z');
    expect(normal.proposal?.tasks).toEqual([
      { title: 'Call the bank', description: null, dueDate: '2026-11-22', priority: null, files: [] },
      { title: 'Review the contract', description: null, dueDate: null, priority: null, files: [] },
    ]);
    expect(normal).toMatchObject({ stepCount: 3, text: 'I proposed 2 tasks. Check and accept them in the conversation.' });
    expect(normal.toolCalls.map((call) => call.label)).toEqual(['Calculated 1 date', 'Proposed tasks']);
    expect((await run('2026-11-30T15:00:00Z')).proposal?.tasks[0]?.dueDate).toBe('2026-12-01');
    expect((await run('2026-12-31T15:00:00Z')).proposal?.tasks[0]?.dueDate).toBe('2027-01-01');
    expect((await run('2026-12-01T02:30:00Z')).proposal?.tasks[0]?.dueDate).toBe('2026-12-01');
  });

  it('[ai:chat-fake-uses-tools] each task with "tomorrow" becomes an item of the calculation, in order, and the title that only had the word stays as it came', async () => {
    const result = await runChatAnswer(
      baseOptions({ now: at('2026-11-21T15:00:00Z'), question: 'create tasks: Tomorrow; Pay the bill TOMORROW; No deadline', contextSources: [source(90, { kind: 'list', id: LIST_ID, ref: null, citable: false, task: null })], port: memoryPort({ proposalList: { localOnly: false } }).port }),
    );
    expect(result.proposal?.tasks).toEqual([
      { title: 'Tomorrow', description: null, dueDate: '2026-11-22', priority: null, files: [] },
      { title: 'Pay the bill', description: null, dueDate: '2026-11-22', priority: null, files: [] },
      { title: 'No deadline', description: null, dueDate: null, priority: null, files: [] },
    ]);
    expect(result.toolCalls.map((call) => call.label)).toEqual(['Calculated 2 dates', 'Proposed tasks']);
  });

  it('[ai:chat-fake-uses-tools] with no list in the context, it uses the open list (or the list of the open task) through get_session; the attached context wins; with no page, the proposal goes without a list', async () => {
    const question = 'create tasks: Call the bank tomorrow';
    const onList = memoryPort({ page: { kind: 'list', list: info() }, proposalList: { localOnly: false } });
    const first = await runChatAnswer(baseOptions({ now: at('2026-11-21T15:00:00Z'), port: onList.port, question }));
    expect(first.proposal).toMatchObject({ listId: LIST_ID, tasks: [{ title: 'Call the bank', dueDate: '2026-11-22' }] });
    expect(first).toMatchObject({ stepCount: 4, text: 'I proposed 1 task. Check and accept it in the conversation.' });
    expect(first.toolCalls.map((call) => call.label)).toEqual(['Viewed the open page', 'Calculated 1 date', 'Proposed tasks']);
    expect(onList.asked).toEqual(['session', `proposal_list:${LIST_ID}`]);

    const onTask = memoryPort({ page: { kind: 'task', ref: 'TASK-4', title: 'Record', list: { id: OTHER_LIST_ID, name: 'Ideas' }, localOnly: false }, proposalList: { localOnly: false } });
    expect((await runChatAnswer(baseOptions({ port: onTask.port, question: 'create tasks: A' }))).proposal).toMatchObject({ listId: OTHER_LIST_ID });

    const attached = memoryPort({ page: { kind: 'list', list: info(OTHER_LIST_ID) }, proposalList: { localOnly: false } });
    const withContext = await runChatAnswer(baseOptions({ port: attached.port, question, contextSources: [source(90, { kind: 'list', id: LIST_ID, ref: null, citable: false, task: null })] }));
    expect(withContext.proposal?.listId).toBe(LIST_ID);
    expect(attached.asked).not.toContain('session');

    const onDoc = memoryPort({ page: { kind: 'doc', ref: 'DOC-1', title: 'Briefing', localOnly: false } });
    expect((await runChatAnswer(baseOptions({ port: onDoc.port, question: 'create tasks: A' }))).proposal?.listId).toBeNull();
    expect((await runChatAnswer(baseOptions({ question: 'create tasks: A' }))).proposal?.listId).toBeNull();
  });

  it('[ai:chat-fake-uses-tools] a "Local only" page read through get_session marks the reply as "Local only", and a calculation with an error leaves the task without a due date', async () => {
    const local = memoryPort({ page: { kind: 'list', list: { ...info(), localOnly: true } }, proposalList: { localOnly: true } });
    const result = await runChatAnswer(baseOptions({ port: local.port, provider: 'fake_local', model: 'fake-local-chat', question: 'create tasks: A' }));
    expect(result).toMatchObject({ localOnly: true, proposal: { listId: LIST_ID } });
    const broken = await runChatAnswer(baseOptions({ timeZone: 'Marte/Olympus', question: 'create tasks: Call tomorrow', contextSources: [source(90, { kind: 'list', id: LIST_ID, ref: null, citable: false, task: null })], port: memoryPort({ proposalList: { localOnly: false } }).port }));
    expect(broken.proposal?.tasks).toEqual([{ title: 'Call tomorrow', description: null, dueDate: null, priority: null, files: [] }]);
    expect(broken.toolCalls.map((call) => [call.label, call.status])).toEqual([['Calculated 1 date', 'failed'], ['Proposed tasks', 'done']]);
  });
});

describe('the chat through the real SDKs', () => {
  interface Sent {
    readonly url: string;
    readonly body: unknown;
  }

  function scriptedFetch(sent: Sent[], responses: readonly (() => Response)[]): typeof fetch {
    return async (input, init) => {
      const text = typeof init?.body === 'string' ? init.body : '';
      sent.push({ url: input instanceof Request ? input.url : input.toString(), body: text === '' ? null : JSON.parse(text) });
      const respond = responses[sent.length - 1] ?? (() => new Response('{}', { status: 500 }));
      return Promise.resolve(respond());
    };
  }

  const sse = (chunks: readonly unknown[]) => () =>
    new Response(chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });

  function at(value: unknown, ...path: (string | number)[]): unknown {
    let current: unknown = value;
    for (const key of path) current = typeof current === 'object' && current !== null ? Reflect.get(current, key) : undefined;
    return current;
  }

  const keyEnv = (name: string) => readAiEnv({ [name]: `key-${randomUUID()}` });

  it('[ai:openai-responses] GPT-6.2 Sol in the chat goes to `/responses` with the tools, without `reasoning effort` `none`', async () => {
    const sent: Sent[] = [];
    const runtime = createAiRuntime({ env: keyEnv('OPENAI_API_KEY'), loadModule: loadSdkModule, fetch: scriptedFetch(sent, [() => new Response('{"error":{"message":"x"}}', { status: 401, headers: { 'content-type': 'application/json' } })]) });

    const result = await runChatAnswer(baseOptions({ runtime, provider: 'openai', model: 'gpt-6.2-sol' }));

    expect(result.status).toBe('failed');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('https://api.openai.com/v1/responses');
    expect(at(sent[0]?.body, 'model')).toBe('gpt-6.2-sol');
    expect(Array.isArray(at(sent[0]?.body, 'tools'))).toBe(true);
    expect(at(sent[0]?.body, 'reasoning', 'effort')).not.toBe('none');
    expect(at(sent[0]?.body, 'reasoning_effort')).toBeUndefined();
    for (const name of ['temperature', 'top_p']) expect(at(sent[0]?.body, name)).toBeUndefined();
  });

  it('[ai:openai-responses] the OpenAI provider creates every chat model through the Responses API', async () => {
    const sent: Sent[] = [];
    const runtime = createAiRuntime({ env: keyEnv('OPENAI_API_KEY'), loadModule: loadSdkModule, fetch: scriptedFetch(sent, []) });
    for (const model of ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna']) {
      const language = await runtime.provider('openai')?.languageModel(model);
      expect(language?.provider).toBe('openai.responses');
      await expect(language?.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }] })).rejects.toBeDefined();
    }
    expect(sent.map((request) => request.url)).toEqual(Array.from({ length: 4 }, () => 'https://api.openai.com/v1/responses'));
  });

  it('Gemini 4 Hydrogen in the chat returns the thought signature in the next step and does not send temperature, top_p or top_k', async () => {
    const sent: Sent[] = [];
    const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 12 };
    const runtime = createAiRuntime({
      env: keyEnv('GOOGLE_GENERATIVE_AI_API_KEY'),
      loadModule: loadSdkModule,
      fetch: scriptedFetch(sent, [
        sse([{ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'search', args: { query: 'overdue' } }, thoughtSignature: 'signature-1' }] }, finishReason: 'STOP' }], usageMetadata }]),
        sse([{ candidates: [{ content: { role: 'model', parts: [{ text: 'No tasks overdue.' }] }, finishReason: 'STOP' }], usageMetadata }]),
      ]),
    });
    const { port, asked } = memoryPort();

    const result = await runChatAnswer(baseOptions({ runtime, port, provider: 'google', model: 'gemini-4-hydrogen' }));

    expect(result).toMatchObject({ status: 'done', text: 'No tasks overdue.', stepCount: 2 });
    expect(asked).toEqual(['search:overdue']);
    expect(sent.map((request) => request.url)).toEqual(Array.from({ length: 2 }, () => 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse'));
    const replayed = JSON.stringify(at(sent[1]?.body, 'contents'));
    expect(replayed).toContain('"thoughtSignature":"signature-1"');
    for (const request of sent) {
      for (const name of ['temperature', 'topP', 'topK']) expect(at(request.body, 'generationConfig', name)).toBeUndefined();
    }
  });

  it('[ai:chat-attach] runChatAnswer executes attach_file tool calls and returns recorded edits', async () => {
    const edit = {
      editId: randomUUID(),
      taskId: randomUUID(),
      ref: 'TASK-7',
      title: 'Read PDF',
      changes: [{ field: 'attachment' as const, label: 'Attachment', before: '—', after: 'FILE-1 contract.pdf' }],
      state: 'applied' as const,
    };
    const runtime = scriptedRuntime([
      toolStep('attach_file', JSON.stringify({ ref: 'TASK-7', fileRef: 'FILE-1' })),
      textStep('Done, I attached the file FILE-1 to TASK-7.'),
    ]);
    const { port } = memoryPort();
    port.attachFile = () => Promise.resolve({ kind: 'applied', edit });
    const events: string[] = [];
    const result = await runChatAnswer(
      baseOptions({
        runtime,
        port,
        question: 'Attach FILE-1 to TASK-7',
        emit: (event) => events.push(event.type),
      }),
    );

    expect(result.status).toBe('done');
    expect(result.edits).toEqual([edit]);
    expect(events).toEqual(['tool', 'tool', 'delta']);
  });

  it('[ai:chat-doc-edit] runChatAnswer executes edit_doc tool calls and does not add a task edit card', async () => {
    const runtime = scriptedRuntime([
      toolStep('edit_doc', JSON.stringify({ ref: 'DOC-3', edits: [{ oldText: 'old', newText: 'new' }] })),
      textStep('Done, I edited DOC-3.'),
    ]);
    const { port } = memoryPort();
    let called: unknown = null;
    port.editDoc = (input, seq) => {
      called = { input, seq };
      return Promise.resolve({ kind: 'applied', ref: 'DOC-3', title: 'Q4 plan' });
    };
    const events: string[] = [];
    const result = await runChatAnswer(
      baseOptions({
        runtime,
        port,
        question: 'Edit DOC-3',
        emit: (event) => events.push(event.type),
      }),
    );

    expect(result.status).toBe('done');
    expect(result.edits).toEqual([]);
    expect(called).toEqual({ input: { ref: 'DOC-3', edits: [{ oldText: 'old', newText: 'new', replaceAll: false }] }, seq: 1 });
    expect(result.toolCalls.map((call) => [call.label, call.kind, call.status])).toEqual([['Edited DOC-3', 'write', 'done']]);
    expect(events).toEqual(['tool', 'tool', 'delta']);
  });
});
