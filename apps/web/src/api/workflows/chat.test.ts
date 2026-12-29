import { it, expect, describe } from 'vitest';
import type { AiProviderInfo, ChatMessageOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { deleteConversation, unrateAnswer } from '../endpoints/chat';
import { chatProvidersOf } from '../mappers/chat';
import { queryKeys } from '../query-keys/index';
import type { UploadHooks } from './attachments';
import {
  fetchChatProviders,
  fetchConversations,
  fetchConversation,
  createConversation,
  renameConversation,
  rateAnswer,
  fetchContextOptions,
  rateOutcome,
  createChatUploadQueue,
} from './chat';
import { chatSelectionOf, contextWithUploads } from './chat-client';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const QUESTION = '019a0000-0000-7000-8000-000000000c02';
const ANSWER = '019a0000-0000-7000-8000-000000000c03';
const TASK = '019a0000-0000-7000-8000-000000000c04';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
const AT = '2026-11-19T12:00:00.000Z';
const RESETS_AT = '2026-11-20T03:00:00.000Z';

interface Call {
  method: string;
  url: string;
  body: unknown;
  key: string | null;
}

function recordingClient(...replies: Response[]) {
  const calls: Call[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({
        method: init?.method ?? 'GET',
        url: urlOf(input),
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
        key: new Headers(init?.headers).get('Idempotency-Key'),
      });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const USER: ChatMessageOutput = {
  id: QUESTION,
  role: 'user',
  status: null,
  markdown: 'What is the deadline of TASK-12?',
  createdAt: AT,
  context: [
    { kind: 'task', id: TASK, label: 'Review contract', hint: 'TASK-12' },
    { kind: 'file', id: TASK, label: 'contract.pdf', hint: null },
  ],
  feedback: null,
};

const ANSWER_OUTPUT: ChatMessageOutput = {
  id: ANSWER,
  role: 'assistant',
  status: 'done',
  markdown: 'The deadline is Friday [1].',
  createdAt: AT,
  toolCalls: [
    { id: 't1', kind: 'read', label: 'Read TASK-12', status: 'done', resultCount: 1 },
    { id: 't2', kind: 'search', label: 'Searched "deadline"', status: 'failed', resultCount: null },
  ],
  citations: [
    { n: 1, kind: 'task', ref: 'TASK-12', title: 'Review contract', revision: 3, excerpt: 'Due Friday.', where: 'Description', fileId: null },
    { n: 2, kind: 'doc', ref: 'DOC-2', title: 'Minutes', revision: 1, excerpt: 'Agreed.', where: null, fileId: null },
  ],
  tasks: [
    { ref: 'TASK-12', title: 'Review contract', statusName: 'To do', statusGroup: 'not_started', priority: 'high', assigneeName: 'Ana', dueDate: '2026-11-21' },
    { ref: 'TASK-13', title: 'Sign', statusName: 'Done', statusGroup: 'closed', priority: null, assigneeName: null, dueDate: null },
  ],
  unsupportedClaims: 2,
  provider: 'fake',
  model: 'fake-chat',
  modelName: 'Test reply',
  feedback: { rating: 'down', reason: 'wrong_source', note: 'Cited the minutes.' },
};

const PROVIDERS: AiProviderInfo[] = [
  {
    id: 'anthropic',
    name: 'Cloud A',
    kind: 'cloud',
    unavailable: null,
    credential: { kind: 'key', state: 'configured', source: 'workspace', setAt: RESETS_AT },
    models: [
      { id: 'model-a', name: 'Model A', description: 'Balanced', purpose: 'chat' },
      { id: 'embed-a', name: 'Vectors A', description: 'Vectors', purpose: 'embedding' },
    ],
    budget: { day: '2026-11-19', limitMicros: 5_000_000, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT },
  },
  {
    id: 'ollama',
    name: 'Local',
    kind: 'local',
    unavailable: 'missing_url',
    credential: { kind: 'url', state: 'missing', source: null, setAt: null },
    models: [{ id: 'llama3.1', name: 'Llama 3.1', description: 'Local', purpose: 'chat' }],
    budget: { day: '2026-11-19', limitMicros: 0, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT },
  },
  {
    id: 'openai',
    name: 'Vectors only',
    kind: 'cloud',
    unavailable: null,
    credential: { kind: 'key', state: 'configured', source: 'environment', setAt: null },
    models: [{ id: 'embed-b', name: 'Vectors B', description: 'Vectors', purpose: 'embedding' }],
    budget: { day: '2026-11-19', limitMicros: 0, spentMicros: 0, reservedMicros: 0, calls: 0, inFlight: 0, maxInFlight: 3, resetsAt: RESETS_AT },
  },
];

describe('[web-api:chat-adapter] chat through the API', () => {

  it('[web-api:chat-adapter] only the chat models go in the selector, with the unavailability sentence; a provider without a chat model stays out', async () => {
    const expected = [
      { id: 'anthropic', name: 'Cloud A', kind: 'cloud', models: [{ id: 'model-a', name: 'Model A', description: 'Balanced' }] },
      { id: 'ollama', name: 'Local', kind: 'local', models: [{ id: 'llama3.1', name: 'Llama 3.1', description: 'Local' }], unavailable: 'The Ollama address is missing' },
    ];
    expect(chatProvidersOf(PROVIDERS)).toEqual(expected);

    const { api, calls } = recordingClient(json(200, { providers: PROVIDERS, mode: 'auto', secretsKey: 'missing', appModels: { cloud: { ref: null, source: null }, local: { ref: null, source: null } }, brainAbilities: { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true } }));
    expect(await fetchChatProviders(api, WS)).toEqual({
      providers: expected,
      budgets: {
        anthropic: { limitMicros: 5_000_000, resetsAt: RESETS_AT },
        ollama: { limitMicros: 0, resetsAt: RESETS_AT },
        openai: { limitMicros: 0, resetsAt: RESETS_AT },
      },
      workspaceDefault: null,
    });
    expect(calls).toEqual([{ method: 'GET', url: `/api/workspaces/${WS}/ai/providers`, body: undefined, key: null }]);
  });

  it('[web-api:chat-workspace-default] the catalog brings the workspace’s actions model as the chat default: the cloud one, otherwise the local one, otherwise none', async () => {
    const slots = (cloud: { provider: string; model: string } | null, local: { provider: string; model: string } | null) => ({
      cloud: { ref: cloud, source: cloud === null ? null : 'workspace' },
      local: { ref: local, source: local === null ? null : 'environment' },
    });
    const read = async (appModels: unknown) => (await fetchChatProviders(recordingClient(json(200, { providers: PROVIDERS, mode: 'auto', secretsKey: 'configured', appModels, brainAbilities: { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true } })).api, WS)).workspaceDefault;

    expect(await read(slots({ provider: 'anthropic', model: 'model-a' }, { provider: 'ollama', model: 'llama3.1' }))).toEqual({ providerId: 'anthropic', modelId: 'model-a' });
    expect(await read(slots(null, { provider: 'ollama', model: 'llama3.1' }))).toEqual({ providerId: 'ollama', modelId: 'llama3.1' });
    expect(await read(slots(null, null))).toBeNull();
  });

  it('[web-api:default-model] the catalog default (origin `default`) opens the new chat, and a conversation with a model that left falls back to it', async () => {
    const appModels = { cloud: { ref: { provider: 'anthropic', model: 'model-a' }, source: 'default' }, local: { ref: null, source: null } };
    const catalog = await fetchChatProviders(recordingClient(json(200, { providers: PROVIDERS, mode: 'auto', secretsKey: 'configured', appModels, brainAbilities: { editTasks: true, attachFiles: true, editDocs: true, archiveDocs: true, structure: true } })).api, WS);
    expect(catalog.workspaceDefault).toEqual({ providerId: 'anthropic', modelId: 'model-a' });
    expect(chatSelectionOf(null, null, catalog.providers, catalog.workspaceDefault)).toEqual({ providerId: 'anthropic', modelId: 'model-a' });
    expect(chatSelectionOf(null, { providerId: 'anthropic', modelId: 'claude-opus-5-5' }, catalog.providers, catalog.workspaceDefault)).toEqual({ providerId: 'anthropic', modelId: 'model-a' });
  });

  it('[web-api:chat-adapter] history, conversation, create, rename and delete: paths, cursors and Idempotency-Key on the writes', async () => {
    const summary = { id: CONVERSATION, title: 'Deadlines', updatedAt: AT, preview: 'The deadline is Friday' };
    const { api, calls } = recordingClient(
      json(200, { items: [summary], nextCursor: 'c2' }),
      json(200, { items: [], nextCursor: null }),
      json(200, { id: CONVERSATION, title: 'Deadlines', selection: { provider: 'fake', model: 'fake-chat' }, messages: [USER, { ...ANSWER_OUTPUT, status: 'failed', errorCode: 'timeout' }], earlierCursor: 'before' }),
      json(200, { id: CONVERSATION, title: 'Deadlines', selection: null, messages: [], earlierCursor: null }),
      json(404, { error: { code: 'not_found', message: 'x', traceId: TRACE, details: { resource: 'conversation' } } }),
      json(201, summary),
      json(201, summary),
      json(200, { ...summary, title: 'New name' }),
      json(200, { id: CONVERSATION }),
    );

    expect(await fetchConversations(api, WS, null)).toEqual({ items: [summary], nextCursor: 'c2' });
    expect(await fetchConversations(api, WS, 'c2')).toEqual({ items: [], nextCursor: null });
    const read = await fetchConversation(api, WS, CONVERSATION, null);
    expect(read?.selection).toEqual({ providerId: 'fake', modelId: 'fake-chat' });
    expect(read?.earlierCursor).toBe('before');
    expect(read?.failures).toEqual({ [ANSWER]: { code: 'timeout', providerId: 'fake' } });
    expect(read?.conversation.messages.map((message) => message.status)).toEqual([undefined, 'failed']);
    expect((await fetchConversation(api, WS, CONVERSATION, 'before'))?.selection).toBeNull();
    expect(await fetchConversation(api, WS, CONVERSATION, null)).toBeNull();
    expect(await createConversation(api, WS)).toEqual(summary);
    expect(await createConversation(api, WS, 'Deadlines')).toEqual(summary);
    expect((await renameConversation(api, WS, CONVERSATION, 'New name')).title).toBe('New name');
    await deleteConversation(api, WS, CONVERSATION);

    const base = `/api/workspaces/${WS}/chat/conversations`;
    expect(calls).toEqual([
      { method: 'GET', url: base, body: undefined, key: null },
      { method: 'GET', url: `${base}?cursor=c2`, body: undefined, key: null },
      { method: 'GET', url: `${base}/${CONVERSATION}`, body: undefined, key: null },
      { method: 'GET', url: `${base}/${CONVERSATION}?before=before`, body: undefined, key: null },
      { method: 'GET', url: `${base}/${CONVERSATION}`, body: undefined, key: null },
      { method: 'POST', url: base, body: {}, key: 'key-1' },
      { method: 'POST', url: base, body: { title: 'Deadlines' }, key: 'key-2' },
      { method: 'PATCH', url: `${base}/${CONVERSATION}`, body: { title: 'New name' }, key: 'key-3' },
      { method: 'DELETE', url: `${base}/${CONVERSATION}`, body: undefined, key: 'key-4' },
    ]);
  });

  it('[web-api:chat-adapter] rate and remove the rating: the reason underlined, the note trimmed only in the negative', async () => {
    const { api, calls } = recordingClient(
      json(200, { messageId: ANSWER, feedback: { rating: 'up', reason: null, note: null } }),
      json(200, { messageId: ANSWER, feedback: { rating: 'down', reason: 'not_found', note: 'The minutes were missing' } }),
      json(200, { messageId: ANSWER, feedback: { rating: 'down', reason: null, note: null } }),
      json(200, { messageId: ANSWER, feedback: { rating: 'down', reason: 'other', note: null } }),
      json(200, { messageId: ANSWER, feedback: null }),
    );

    expect(await rateAnswer(api, WS, CONVERSATION, ANSWER, { rating: 'up', note: 'ignored' })).toEqual({ rating: 'up' });
    expect(await rateAnswer(api, WS, CONVERSATION, ANSWER, { rating: 'down', reason: 'not-found', note: '  The minutes were missing  ' })).toEqual({ rating: 'down', reason: 'not-found', note: 'The minutes were missing' });
    expect(await rateAnswer(api, WS, CONVERSATION, ANSWER, { rating: 'down', note: '   ' })).toEqual({ rating: 'down' });
    expect(await rateAnswer(api, WS, CONVERSATION, ANSWER, { rating: 'down', reason: 'other' })).toEqual({ rating: 'down', reason: 'other' });
    await unrateAnswer(api, WS, CONVERSATION, ANSWER);

    const url = `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${ANSWER}/rating`;
    expect(calls.map((call) => [call.method, call.url, call.body, call.key])).toEqual([
      ['PUT', url, { rating: 'up' }, 'key-1'],
      ['PUT', url, { rating: 'down', reason: 'not_found', note: 'The minutes were missing' }, 'key-2'],
      ['PUT', url, { rating: 'down' }, 'key-3'],
      ['PUT', url, { rating: 'down', reason: 'other' }, 'key-4'],
      ['DELETE', url, undefined, 'key-5'],
    ]);
  });

  it('[web-api:chat-adapter] the + menu reads the items with the trimmed text, the type and the limit', async () => {
    const items = [{ kind: 'list', id: TASK, label: 'Backlog', hint: 'Product / Backlog' }];
    const { api, calls } = recordingClient(json(200, { items }), json(200, { items: [] }), json(200, { items: [] }));

    expect(await fetchContextOptions(api, WS, { q: ' back ', kind: 'list', limit: 5 })).toEqual([{ kind: 'list', id: TASK, label: 'Backlog', hint: 'Product / Backlog' }]);
    expect(await fetchContextOptions(api, WS, { q: '   ' })).toEqual([]);
    expect(await fetchContextOptions(api, WS, {})).toEqual([]);
    const url = `/api/workspaces/${WS}/chat/context-options`;
    expect(calls.map((call) => call.url)).toEqual([`${url}?q=back&kind=list&limit=5`, url, url]);
  });

  it('[web-api:chat-adapter] the chat keys sit under the workspace and under the chat prefix', () => {
    const prefix = queryKeys.chat(WS);
    for (const key of [queryKeys.chatConversations(WS), queryKeys.chatConversation(WS, CONVERSATION), queryKeys.chatContextOptions(WS, ' x ', null), queryKeys.chatContextOptions(WS, '', 'doc')]) {
      expect(key.slice(0, prefix.length)).toEqual([...prefix]);
      expect(key.slice(0, 2)).toEqual([...queryKeys.workspace(WS)]);
    }
    expect(queryKeys.chatContextOptions(WS, ' x ', null)).toEqual(queryKeys.chatContextOptions(WS, 'x', null));
    expect(queryKeys.chatContextOptions(WS, 'x', null)).not.toEqual(queryKeys.chatContextOptions(WS, 'x', 'task'));
    expect(TRACE).toHaveLength(32);
  });
});

describe('[web-api:chat-web-saved-failure] the stored answer that failed', () => {

  it('[web-api:chat-web-saved-failure] the read keeps the code and the provider of each answer that failed; one that fails for another reason stays an error', async () => {
    const { api } = recordingClient(
      json(200, { id: CONVERSATION, title: 'Deadlines', selection: null, messages: [USER, { ...ANSWER_OUTPUT, provider: undefined, status: 'failed', errorCode: 'internal' }], earlierCursor: null }),json(500, { error: { code: 'internal', message: 'x', traceId: TRACE } }), json(500, { error: { code: 'internal', message: 'x', traceId: TRACE } }), json(500, { error: { code: 'internal', message: 'x', traceId: TRACE } }));
    expect((await fetchConversation(api, WS, CONVERSATION, null))?.failures).toEqual({ [ANSWER]: { code: 'internal', providerId: null } });
    await expect(fetchConversation(api, WS, CONVERSATION, null)).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('[web-api:chat-web-rate] rate the answer', () => {
  it('[web-api:chat-web-rate] positive, negative with reason and note, and removal save and return the rating as it was left', async () => {
    const { api, calls } = recordingClient(
      json(200, { messageId: ANSWER, feedback: { rating: 'up', reason: null, note: null } }),
      json(200, { messageId: ANSWER, feedback: { rating: 'down', reason: 'missing_context', note: 'The minutes were missing' } }),
      json(200, { messageId: ANSWER, feedback: null }),
    );
    expect(await rateOutcome(api, WS, CONVERSATION, ANSWER, { rating: 'up' })).toEqual({ ok: true, feedback: { rating: 'up' } });
    expect(await rateOutcome(api, WS, CONVERSATION, ANSWER, { rating: 'down', reason: 'missing-context', note: 'The minutes were missing' })).toEqual({
      ok: true,
      feedback: { rating: 'down', reason: 'missing-context', note: 'The minutes were missing' },
    });
    expect(await rateOutcome(api, WS, CONVERSATION, ANSWER, null)).toEqual({ ok: true, feedback: null });
    expect(calls.map((call) => [call.method, call.body])).toEqual([
      ['PUT', { rating: 'up' }],
      ['PUT', { rating: 'down', reason: 'missing_context', note: 'The minutes were missing' }],
      ['DELETE', undefined],
    ]);
  });

  it('[web-api:chat-web-rate] removing an already reviewed rating is reviewed; any other failure is failed (the mark comes back)', async () => {
    const reviewed = { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['messageId'], code: 'rating_reviewed' }] } } };
    const notRateable = { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['messageId'], code: 'message_not_rateable' }] } } };
    const { api } = recordingClient(json(422, reviewed), json(422, notRateable));
    expect(await rateOutcome(api, WS, CONVERSATION, ANSWER, null)).toMatchObject({ ok: false, reason: 'reviewed' });
    expect(await rateOutcome(api, WS, CONVERSATION, ANSWER, { rating: 'up' })).toMatchObject({ ok: false, reason: 'failed' });
  });
});

describe('[web-api:chat-web-file] the computer’s files in the conversation', () => {
  const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const FILE_ID = '019a0000-0000-7000-8000-000000000f01';
  const ATTACHMENT = {
    id: '019a0000-0000-7000-8000-000000000a01',
    ownerId: CONVERSATION,
    file: { id: FILE_ID, ref: 'FILE-3', name: 'proposal.txt', mimeType: 'text/plain', sizeBytes: 2048 },
    author: { kind: 'user', id: '019a0000-0000-7000-8000-000000000b01', name: 'Ana' },
    createdAt: AT,
  };

  it('[web-api:chat-web-file] the file uploads, links to the conversation’s id and enters the context as a file', async () => {
    const { api, calls } = recordingClient(json(201, ATTACHMENT));
    const added: unknown[] = [];
    let ids = 0;
    const queue = createChatUploadQueue(api, WS, CONVERSATION, {
      onFile: (item) => added.push(item),
      newId: () => `local-${String((ids += 1))}`,
      upload: () => Promise.resolve({ id: FILE_ID }),
    });
    queue.enqueue([new File(['text'], 'proposal.txt', { type: 'text/plain' })]);
    await flush();
    await flush();
    expect(calls).toEqual([{ method: 'POST', url: `/api/workspaces/${WS}/items/${CONVERSATION}/attachments`, body: { fileId: FILE_ID }, key: 'key-1' }]);
    expect(added).toEqual([{ kind: 'file', id: FILE_ID, label: 'proposal.txt', hint: '2 KB' }]);
    expect(queue.getState()).toEqual([]);
  });

  it('[web-api:chat-web-file] while it uploads and when it fails, the queue shows as chips with upload; the failure has the fixed sentence, and the uploaded file is discarded on removal', async () => {
    const lost = { error: { code: 'validation', message: 'x', traceId: TRACE, details: { issues: [{ path: ['fileId'], code: 'owner_archived' }] } } };
    const other = { ...ATTACHMENT, file: { ...ATTACHMENT.file, id: '019a0000-0000-7000-8000-000000000f02' } };
    const { api, calls } = recordingClient(json(422, lost), json(200, { items: [other] }), json(422, lost), json(200, { id: FILE_ID }));
    let progress: ((percent: number) => void) | undefined;
    let finish: ((file: { id: string }) => void) | undefined;
    const queue = createChatUploadQueue(api, WS, CONVERSATION, {
      onFile: () => undefined,
      newId: () => 'local-1',
      upload: (_file: File, hooks: UploadHooks) =>
        new Promise((resolve) => {
          progress = hooks.onProgress;
          finish = resolve;
        }),
    });
    queue.enqueue([new File(['text'], 'spreadsheet.csv')]);
    progress?.(40);
    const context = [{ kind: 'task' as const, id: TASK, label: 'Review contract', hint: 'TASK-12' }];
    expect(contextWithUploads(context, queue.getState())).toEqual([
      ...context,
      { kind: 'file', id: 'local-1', label: 'spreadsheet.csv', hint: '4 B', upload: { status: 'uploading', progress: 40, error: null } },
    ]);

    finish?.({ id: FILE_ID });
    await flush();
    await flush();
    expect(contextWithUploads([], queue.getState())).toEqual([
      { kind: 'file', id: 'local-1', label: 'spreadsheet.csv', hint: '4 B', upload: { status: 'failed', progress: 100, error: "The item was archived and doesn't accept attachments." } },
    ]);

    queue.retry('local-1');
    await flush();
    await flush();
    queue.cancel('local-1');
    await flush();
    expect(queue.getState()).toEqual([]);
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ['POST', `/api/workspaces/${WS}/items/${CONVERSATION}/attachments`],
      ['GET', `/api/workspaces/${WS}/items/${CONVERSATION}/attachments`],
      ['POST', `/api/workspaces/${WS}/items/${CONVERSATION}/attachments`],
      ['DELETE', `/api/workspaces/${WS}/files/${FILE_ID}`],
    ]);
  });
});
