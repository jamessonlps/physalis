import { ChatMessageOutput, ChatSource, HierarchyOutput, ListAiPoliciesOutput, notFound, TaskOutput, type AiUsageToday, type ChatHere } from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, steppingClock, SEARCH_HIT, TASK, TOKEN, USER, WORKSPACE_ID, WORKSPACES } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';
import { flattenHierarchy, fold, listPath, pickLists, resolvePage, type ChatHierarchy, type OpenTask } from './session.ts';
import { chatToolPort } from './tools.ts';

const tracing = installTracing();
afterAll(async () => {
  await tracing.dispose();
});
beforeEach(() => {
  tracing.reset();
});

const id = (n: number) => `019a0000-0000-7000-8000-0000000${String(n).padStart(5, '0')}`;
const S_CHANNEL = id(1);
const S_PERSONAL = id(2);
const F_VIDEOS = id(3);
const L_SCRIPTS = id(4);
const L_IDEAS = id(5);
const L_JOURNAL = id(6);
const D_BRIEFING = id(7);
const D_NOTES = id(8);
const D_JOURNAL = id(9);

const STATUS = (n: number, name: string, group: 'not_started' | 'active' | 'closed') => ({ id: id(100 + n), name, color: 'gray', group, isDefault: n === 1 });
const doc = (docId: string, ref: string, title: string) => ({ id: docId, ref, title });

const TREE = HierarchyOutput.parse({
  spaces: [
    {
      id: S_CHANNEL,
      name: 'Channel',
      folders: [
        {
          id: F_VIDEOS,
          name: 'Videos',
          folders: [],
          lists: [
            { id: L_SCRIPTS, name: 'Scripts', openCount: 2, statuses: [STATUS(1, 'To do', 'not_started'), STATUS(2, 'In progress', 'active'), STATUS(3, 'Published', 'closed')], docs: [doc(D_BRIEFING, 'DOC-1', 'Briefing')] },
          ],
          docs: [],
        },
      ],
      lists: [{ id: L_IDEAS, name: 'Ideas', openCount: 0, statuses: [STATUS(4, 'New', 'not_started')], docs: [] }],
      docs: [doc(D_NOTES, 'DOC-2', 'Notes of the channel')],
    },
    {
      id: S_PERSONAL,
      name: 'Personal',
      folders: [],
      lists: [{ id: L_JOURNAL, name: 'Journal', openCount: 1, statuses: [STATUS(5, 'Open', 'active')], docs: [doc(D_JOURNAL, 'DOC-3', 'Reflections')] }],
      docs: [],
    },
  ],
});
const POLICIES = ListAiPoliciesOutput.parse({ spaces: [{ spaceId: S_CHANNEL, name: 'Channel', aiPolicy: 'allowed' }, { spaceId: S_PERSONAL, name: 'Personal', aiPolicy: 'local_only' }] });
const HIERARCHY: ChatHierarchy = flattenHierarchy(TREE, new Set([S_PERSONAL]));

function thrown(message: string): never {
  throw new Error(message);
}

const task = (overrides: Partial<OpenTask> = {}): OpenTask => ({ ref: 'TASK-1', title: 'Review the action', listId: L_SCRIPTS, archived: false, ...overrides });

describe('[api:chat-session-and-lists] the hierarchy as the chat reads it', () => {
  it('[api:chat-session-and-lists] finds the lists in sidebar order (the folders, then the lists of the space), with the path, the statuses in order and the "Local only" mark', () => {
    expect(HIERARCHY.lists.map((list) => [list.name, list.where, list.localOnly, list.spaceId])).toEqual([
      ['Scripts', 'Channel › Videos', false, S_CHANNEL],
      ['Ideas', 'Channel', false, S_CHANNEL],
      ['Journal', 'Personal', true, S_PERSONAL],
    ]);
    expect(HIERARCHY.lists[0]?.statuses).toEqual([
      { name: 'To do', group: 'not_started' },
      { name: 'In progress', group: 'active' },
      { name: 'Published', group: 'closed' },
    ]);
    expect(HIERARCHY.docs.map((entry) => [entry.ref, entry.localOnly])).toEqual([['DOC-1', false], ['DOC-2', false], ['DOC-3', true]]);
    expect(listPath(HIERARCHY.lists.at(0) ?? thrown('no list'))).toBe('Channel › Videos › Scripts');
    expect(fold('Vidéos Café FAÇADE')).toBe('videos cafe facade');
    const withFolderDoc = flattenHierarchy(
      HierarchyOutput.parse({ spaces: [{ id: S_CHANNEL, name: 'Channel', folders: [{ id: F_VIDEOS, name: 'Videos', folders: [], lists: [], docs: [doc(D_BRIEFING, 'DOC-1', 'Briefing')] }], lists: [], docs: [] }] }),
      new Set(),
    );
    expect(withFolderDoc).toEqual({ lists: [], docs: [{ id: D_BRIEFING, ref: 'DOC-1', title: 'Briefing', localOnly: false }] });
  });

  it('[api:chat-session-and-lists] a list in a subfolder carries every folder level in its path, before the lists of the folder above', () => {
    const SUB = '00000000-0000-4000-8000-0000000000f9';
    const DEEP_LIST = '00000000-0000-4000-8000-0000000000f8';
    const nested = flattenHierarchy(
      HierarchyOutput.parse({
        spaces: [
          {
            id: S_CHANNEL,
            name: 'Channel',
            folders: [
              {
                id: F_VIDEOS,
                name: 'Videos',
                folders: [{ id: SUB, name: 'Shorts', folders: [], lists: [{ id: DEEP_LIST, name: 'Reels', openCount: 0, statuses: [], docs: [] }], docs: [doc(D_BRIEFING, 'DOC-1', 'Briefing')] }],
                lists: [],
                docs: [],
              },
            ],
            lists: [],
            docs: [],
          },
        ],
      }),
      new Set(),
    );

    expect(nested.lists.map((list) => [list.name, listPath(list)])).toEqual([['Reels', 'Channel › Videos › Shorts › Reels']]);
    expect(nested.docs.map((entry) => entry.ref)).toEqual(['DOC-1']);
  });

  it('[api:chat-session-and-lists] filters by name or path, ignoring case and accents, and hides the "Local only" spaces from the cloud', () => {
    expect(pickLists(HIERARCHY, null, false).lists.map((list) => list.name)).toEqual(['Scripts', 'Ideas', 'Journal']);
    expect(pickLists(HIERARCHY, null, true).lists.map((list) => list.name)).toEqual(['Scripts', 'Ideas']);
    expect(pickLists(HIERARCHY, 'JÓURNAL', false).lists.map((list) => list.name)).toEqual(['Journal']);
    expect(pickLists(HIERARCHY, 'journal', false).lists.map((list) => list.name)).toEqual(['Journal']);
    expect(pickLists(HIERARCHY, 'VÍDEOS', false).lists.map((list) => list.name)).toEqual(['Scripts']);
    expect(pickLists(HIERARCHY, 'channel', false).lists.map((list) => list.name)).toEqual(['Scripts', 'Ideas']);
    expect(pickLists(HIERARCHY, 'SCRIP', true).lists.map((list) => list.name)).toEqual(['Scripts']);
    expect(pickLists(HIERARCHY, 'jóurnal', true)).toEqual({ lists: [], more: 0 });
    expect(pickLists(HIERARCHY, 'none of this', false)).toEqual({ lists: [], more: 0 });
  });

  it('[api:chat-session-and-lists] returns up to 30 lists and says how many passed the cut', () => {
    const many = (count: number): ChatHierarchy => ({
      lists: Array.from({ length: count }, (_, index) => ({ id: id(1000 + index), name: `List ${String(index + 1)}`, where: 'Channel', spaceId: S_CHANNEL, localOnly: false, statuses: [] })),
      docs: [],
    });
    const exact = pickLists(many(30), null, false);
    expect(exact.lists).toHaveLength(30);
    expect(exact.more).toBe(0);
    const over = pickLists(many(37), null, false);
    expect(over.lists.map((list) => list.name).slice(-1)).toEqual(['List 30']);
    expect(over).toMatchObject({ more: 7 });
    expect(over.lists).toHaveLength(30);
    expect(pickLists(many(37), 'list 3', false).lists.map((list) => list.name)).toEqual(['List 3', 'List 30', 'List 31', 'List 32', 'List 33', 'List 34', 'List 35', 'List 36', 'List 37']);
  });

  it('[api:chat-session-and-lists] resolves the open page: list, task (with its list) and doc, by id or ref; what does not exist becomes no page', () => {
    const page = (here: ChatHere | null, open: OpenTask | null = null, hideLocalOnly = false) => resolvePage(here, HIERARCHY, open, hideLocalOnly);
    expect(page({ kind: 'list', id: L_SCRIPTS })).toEqual({ kind: 'list', list: HIERARCHY.lists[0] });
    expect(page({ kind: 'list', id: id(999) })).toBeNull();
    expect(page(null)).toBeNull();
    expect(page({ kind: 'task', id: 'TASK-1' }, task())).toEqual({ kind: 'task', ref: 'TASK-1', title: 'Review the action', list: { id: L_SCRIPTS, name: 'Scripts' }, localOnly: false });
    expect(page({ kind: 'task', id: 'TASK-1' }, null)).toBeNull();
    expect(page({ kind: 'task', id: 'TASK-1' }, task({ archived: true }))).toBeNull();
    expect(page({ kind: 'task', id: 'TASK-1' }, task({ listId: id(998) }))).toBeNull();
    expect(page({ kind: 'doc', id: D_BRIEFING })).toEqual({ kind: 'doc', ref: 'DOC-1', title: 'Briefing', localOnly: false });
    expect(page({ kind: 'doc', id: 'DOC-2' })).toEqual({ kind: 'doc', ref: 'DOC-2', title: 'Notes of the channel', localOnly: false });
    expect(page({ kind: 'doc', id: 'DOC-9' })).toBeNull();
  });

  it('[api:chat-session-and-lists] with a cloud model, the page in a "Local only" space becomes no page; with the local model it stays', () => {
    const inLocal: [ChatHere, OpenTask | null][] = [
      [{ kind: 'list', id: L_JOURNAL }, null],
      [{ kind: 'task', id: 'TASK-2' }, task({ ref: 'TASK-2', listId: L_JOURNAL })],
      [{ kind: 'doc', id: 'DOC-3' }, null],
    ];
    for (const [here, open] of inLocal) {
      expect(resolvePage(here, HIERARCHY, open, true)).toBeNull();
      expect(resolvePage(here, HIERARCHY, open, false)).not.toBeNull();
    }
    expect(resolvePage({ kind: 'list', id: L_SCRIPTS }, HIERARCHY, null, true)).not.toBeNull();
  });
});

const context = { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID };
const QUESTION = 'Create a task here';

function portWith(core: Partial<ApiCore>, options: { here?: ChatHere | null; hideLocalOnly?: boolean } = {}) {
  const full = createTestApp({
    core: { getHierarchy: () => Promise.resolve(TREE), getAiPolicies: () => Promise.resolve(POLICIES), ...core },
  }).deps.core;
  return chatToolPort({ core: full, context, hideLocalOnly: options.hideLocalOnly ?? true, question: QUESTION, userId: USER.id, here: options.here ?? null, conversationId: randomUUID(), answerId: randomUUID(), onEdit: () => undefined, onDocAction: () => undefined, onStructureAction: () => undefined, onDocEdit: () => undefined });
}

describe('[api:chat-session-and-lists] the port of get_session and list_lists', () => {
  it('[api:chat-session-and-lists] get_session returns the person and the workspace, and the open list with its statuses; with no page, only the person', async () => {
    const none = await portWith({}).session();
    expect(none).toEqual({ person: { name: 'Dev', actorId: ACTOR_ID }, workspaceName: WORKSPACES[0]?.name, page: null });
    const onList = await portWith({}, { here: { kind: 'list', id: L_SCRIPTS } }).session();
    expect(onList.page).toEqual({ kind: 'list', list: HIERARCHY.lists[0] });
    expect(onList.person).toEqual({ name: 'Dev', actorId: ACTOR_ID });
    expect(onList.workspaceName).toBe('Aurora Studio');
  });

  it('[api:chat-session-and-lists] get_session reads the task through the core (id or ref) with its list, and the doc through the hierarchy', async () => {
    const getTask = vi.fn<ApiCore['getTask']>(() => Promise.resolve(TASK));
    const onTask = await portWith({ getTask }, { here: { kind: 'task', id: 'TASK-1' } }).session();
    expect(getTask).toHaveBeenCalledWith(context, 'TASK-1');
    expect(onTask.page).toBeNull();
    const inTree = vi.fn<ApiCore['getTask']>(() => Promise.resolve(TaskOutput.parse({ ...TASK, listId: L_SCRIPTS })));
    const found = await portWith({ getTask: inTree }, { here: { kind: 'task', id: TASK.id } }).session();
    expect(inTree).toHaveBeenCalledWith(context, TASK.id);
    expect(found.page).toEqual({ kind: 'task', ref: 'TASK-1', title: TASK.title, list: { id: L_SCRIPTS, name: 'Scripts' }, localOnly: false });
    const onDoc = await portWith({}, { here: { kind: 'doc', id: 'DOC-1' } }).session();
    expect(onDoc.page).toEqual({ kind: 'doc', ref: 'DOC-1', title: 'Briefing', localOnly: false });
  });

  it('[api:chat-session-and-lists] a deleted, other-workspace or archived task, and a deleted list, become no page; any other core error rises', async () => {
    const here: ChatHere = { kind: 'task', id: 'TASK-1' };
    const missing = portWith({ getTask: () => Promise.reject(new DomainFailure(notFound('task'))) }, { here });
    expect((await missing.session()).page).toBeNull();
    const archived = portWith({ getTask: () => Promise.resolve(TaskOutput.parse({ ...TASK, listId: L_SCRIPTS, archivedAt: '2026-11-20T12:00:00.000Z' })) }, { here });
    expect((await archived.session()).page).toBeNull();
    expect((await portWith({}, { here: { kind: 'list', id: id(997) } }).session()).page).toBeNull();
    expect((await portWith({}, { here: { kind: 'doc', id: id(996) } }).session()).page).toBeNull();
    const broken = portWith({ getTask: () => Promise.reject(new Error('database down')) }, { here });
    await expect(broken.session()).rejects.toThrow('database down');
    const forbidden = portWith({ getTask: () => Promise.reject(new DomainFailure({ kind: 'forbidden' })) }, { here });
    await expect(forbidden.session()).rejects.toBeInstanceOf(DomainFailure);
  });

  it('[api:chat-session-and-lists] with no open page the hierarchy is not even read, and a workspace that does not belong to the person gives an error', async () => {
    const getHierarchy = vi.fn<ApiCore['getHierarchy']>(() => Promise.resolve(TREE));
    await portWith({ getHierarchy }).session();
    expect(getHierarchy).not.toHaveBeenCalled();
    await expect(portWith({ listWorkspaces: () => Promise.resolve([]) }).session()).rejects.toThrow('the conversation workspace does not belong to the person');
    await expect(portWith({ listWorkspaces: () => Promise.resolve(WORKSPACES.map((workspace) => ({ ...workspace, actor: null }))) }).session()).rejects.toThrow('does not belong to the person');
  });

  it('[api:chat-session-and-lists] list_lists returns the visible lists with the accent-insensitive query and the cut at 30, and counts them in the spans', async () => {
    const port = portWith({}, { hideLocalOnly: false });
    expect((await port.listLists(null)).lists.map((list) => list.name)).toEqual(['Scripts', 'Ideas', 'Journal']);
    expect(await port.listLists('jóurnal')).toMatchObject({ lists: [{ id: L_JOURNAL, name: 'Journal', statuses: [{ name: 'Open', group: 'active' }] }], more: 0 });
    const cloud = portWith({}, { hideLocalOnly: true });
    expect((await cloud.listLists('jóurnal')).lists).toEqual([]);
    const big = HierarchyOutput.parse({
      spaces: [
        {
          id: S_CHANNEL,
          name: 'Channel',
          folders: [],
          lists: Array.from({ length: 34 }, (_, index) => ({ id: id(2000 + index), name: `List ${String(index + 1)}`, openCount: 0, statuses: [], docs: [] })),
          docs: [],
        },
      ],
    });
    const cut = await portWith({ getHierarchy: () => Promise.resolve(big) }).listLists(null);
    expect(cut.lists).toHaveLength(30);
    expect(cut.more).toBe(4);
    const counts = tracing.spans().filter((span) => span.name === 'chat.tool').map((span) => [span.attributes['chat.tool_name'], span.attributes['chat.result_count']]);
    expect(counts).toEqual([['list_lists', 3], ['list_lists', 1], ['list_lists', 0], ['list_lists', 30]]);
    await portWith({}, { here: { kind: 'list', id: L_SCRIPTS } }).session();
    await portWith({}).session();
    const sessions = tracing.spans().filter((span) => span.attributes['chat.tool_name'] === 'get_session').map((span) => span.attributes['chat.result_count']);
    expect(sessions).toEqual([1, 0]);
  });
});

const BASE = `/workspaces/${WORKSPACE_ID}/chat`;
const CONVERSATION_ID = randomUUID();
const NOW = '2026-11-22T02:30:00.000Z';
const JSON_HEADERS = { 'Content-Type': 'application/json', ...BEARER };
const USAGE: AiUsageToday = { day: '2026-11-21', resetsAt: '2026-11-22T03:00:00.000Z', budgets: [] };

function startedTurn(text: string): StartedChatTurn {
  const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: text, createdAt: NOW, context: [], feedback: null });
  return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: randomUUID(), question: text, history: [], contextSources: [] };
}

function turnApp(text: string, options: { timezone?: string; now?: string; overrides?: Partial<ApiCore> } = {}) {
  const finished: FinishChatTurnInput[] = [];
  const turn = startedTurn(text);
  const sources: ChatSource[] = [];
  const core: Partial<ApiCore> = {
    authenticate: (token) => Promise.resolve(token === TOKEN ? { ...USER, timezone: options.timezone ?? USER.timezone } : null),
    startChatTurn: () => Promise.resolve(turn),
    startFirstChatTurn: () => Promise.resolve(turn),
    finishChatTurn: (_ctx, _conversationId, answerId, input) => {
      finished.push(input);
      return Promise.resolve({ changed: true, message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null) });
    },
    reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-21', reservedMicros: input.estimateMicros, expiresAt: '2026-11-22T02:33:00.000Z' }),
    settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
    releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
    getAiUsage: () => Promise.resolve(USAGE),
    getHierarchy: () => Promise.resolve(TREE),
    getAiPolicies: () => Promise.resolve(POLICIES),
    chatProposalList: () => Promise.resolve({ localOnly: false }),
    describeChatSources: () => Promise.resolve(sources),
    search: () => Promise.resolve({ items: [{ ...SEARCH_HIT, kind: 'task', matched: ['lexical'] }], nextCursor: null, degraded: false, layers: ['lexical'] }),
    ...options.overrides,
  };
  const { app } = createTestApp({ core, clock: steppingClock(new Date(options.now ?? NOW), 0) });
  return { app, finished };
}

const send = (body: Record<string, unknown>): [string, RequestInit] => [
  `${BASE}/conversations/${CONVERSATION_ID}/messages`,
  { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ messageId: randomUUID(), text: 'x', context: [], provider: 'fake', model: 'fake-chat', ...body }) },
];

describe('[api:chat-session-and-lists] the profile time zone and the open page reach the tools through the route', () => {
  it('[api:chat-session-and-lists] "what day is it today" uses the API clock in the profile time zone: the same instant is Saturday in Sao Paulo and Sunday in Tokyo', async () => {
    const sp = turnApp('What day is today?');
    const spEvents = (await readSse(await sp.app.request(...send({ text: 'What day is today?' })))).events;
    expect(spEvents.find((event) => event.type === 'tool')).toMatchObject({ call: { label: 'Checked the date and time' } });
    expect(sp.finished[0]?.parts).toContainEqual({ type: 'text', text: 'Today is Saturday, Nov 21, 2026.' });
    const tokyo = turnApp('What day is today?', { timezone: 'Asia/Tokyo' });
    await readSse(await tokyo.app.request(...send({ text: 'What day is today?' })));
    expect(tokyo.finished[0]?.parts).toContainEqual({ type: 'text', text: 'Today is Sunday, Nov 22, 2026.' });
  });

  it('[api:chat-session-and-lists] the `here` of the send reaches get_session: "create a task here to tomorrow" uses the open list and the computed due date', async () => {
    const text = 'create tasks: Call the bank tomorrow';
    const app = turnApp(text);
    const events = (await readSse(await app.app.request(...send({ text, here: { kind: 'list', id: L_SCRIPTS } })))).events;
    const labels = events.flatMap((event) => (event.type === 'tool' && event.call.status === 'done' ? [event.call.label] : []));
    expect(labels).toEqual(['Viewed the open page', 'Calculated 1 date', 'Proposed tasks']);
    const proposal = app.finished[0]?.parts.find((part) => part.type === 'task_proposal');
    expect(proposal).toMatchObject({ listId: L_SCRIPTS, tasks: [{ title: 'Call the bank', dueDate: '2026-11-22' }] });
    const bare = turnApp(text);
    await readSse(await bare.app.request(...send({ text })));
    expect(bare.finished[0]?.parts.find((part) => part.type === 'task_proposal')).toMatchObject({ listId: null });
    const invalid = await bare.app.request(...send({ text, here: { kind: 'chat', id: L_SCRIPTS } }));
    expect(invalid.status).toBe(422);
  });

  it('[api:chat-session-and-lists] `here` also applies to retrying and to the first question; the "Local only" page does not reach the cloud model, but it does reach the local one', async () => {
    const text = 'create tasks: A';
    const retried = turnApp(text);
    const retry = await retried.app.request(`${BASE}/conversations/${CONVERSATION_ID}/retry`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ answerId: randomUUID(), provider: 'fake', model: 'fake-chat', here: { kind: 'list', id: L_IDEAS } }),
    });
    await readSse(retry);
    expect(retried.finished[0]?.parts.find((part) => part.type === 'task_proposal')).toMatchObject({ listId: L_IDEAS });

    const first = turnApp(text);
    await readSse(await first.app.request(`${BASE}/messages`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ messageId: randomUUID(), text, context: [], provider: 'fake', model: 'fake-chat', here: { kind: 'doc', id: 'DOC-1' } }) }));
    expect(first.finished[0]?.parts.find((part) => part.type === 'task_proposal')).toMatchObject({ listId: null });

    const here = { kind: 'list', id: L_JOURNAL };
    const cloud = turnApp(text);
    await readSse(await cloud.app.request(...send({ text, here })));
    expect(cloud.finished[0]?.parts.find((part) => part.type === 'task_proposal')).toMatchObject({ listId: null });
    expect(cloud.finished[0]?.parts).toContainEqual({ type: 'privacy', localOnly: false });
    const local = turnApp(text);
    await readSse(await local.app.request(...send({ text, here, provider: 'fake_local', model: 'fake-local-chat' })));
    expect(local.finished[0]?.parts.find((part) => part.type === 'task_proposal')).toMatchObject({ listId: L_JOURNAL });
    expect(local.finished[0]?.parts).toContainEqual({ type: 'privacy', localOnly: true });
  });
});
