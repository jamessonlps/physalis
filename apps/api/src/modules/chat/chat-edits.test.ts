import {
  CHAT_EDIT_CHANGED_AFTER,
  ChatMessageOutput,
  ChatSource,
  conflict,
  ErrorResponse,
  forbidden,
  notFound,
  validation,
  type ChatTaskEdit,
} from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, MCP_TOKEN_TEXT, ORIGIN, USER, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';
import { chatToolPort } from './tools.ts';

const tracing = installTracing();
afterAll(async () => {
  await tracing.dispose();
});
beforeEach(() => {
  tracing.reset();
});

const CONVERSATION_ID = randomUUID();
const MESSAGE_ID = randomUUID();
const EDIT_ID = randomUUID();
const TASK_ID = randomUUID();
const NOW = '2026-11-21T12:00:00.000Z';
const URL = `/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/edits/${EDIT_ID}/undo`;
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;

const EDIT: ChatTaskEdit = {
  editId: EDIT_ID,
  taskId: TASK_ID,
  ref: 'TASK-12',
  title: 'Review the contract',
  changes: [{ field: 'status', label: 'Status', before: 'To do', after: 'In progress' }],
  state: 'applied',
};

const undo = (app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string> = { ...BEARER, 'Idempotency-Key': 'key-1' }, url = URL) =>
  app.request(url, { method: 'POST', headers });

describe('the route that undoes an edit of the Brain', () => {
  it('[api:chat-edit-routes] returns the undone edit, passes the ids and the key to the core and marks the repeat', async () => {
    const undoChatTaskEdit = vi
      .fn<ApiCore['undoChatTaskEdit']>()
      .mockResolvedValueOnce({ response: { edit: { ...EDIT, state: 'undone' } }, replayed: false })
      .mockResolvedValueOnce({ response: { edit: { ...EDIT, state: 'undone' } }, replayed: true });
    const { app } = createTestApp({ core: { undoChatTaskEdit } });

    const first = await undo(app);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ edit: { ...EDIT, state: 'undone' } });
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(undoChatTaskEdit.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, EDIT_ID, 'key-1']);
    expect(undoChatTaskEdit.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });

    const again = await undo(app);
    expect(again.status).toBe(200);
    expect(again.headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:chat-edit-routes] the codes: 401 without a session and with the MCP token, 403 for an agent, 404 for the conversation of another person, 422 for a later change, 409 for a key used by another request; an invalid id and a missing key never reach the core', async () => {
    const undoChatTaskEdit = vi
      .fn<ApiCore['undoChatTaskEdit']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('conversation')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }])))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')));
    const { app } = createTestApp({ core: { undoChatTaskEdit } });

    expect((await undo(app, { Origin: ORIGIN, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { ...BEARER })).status).toBe(422);
    expect((await undo(app, { ...BEARER, 'Idempotency-Key': 'k' }, URL.replace(EDIT_ID, 'not-a-uuid'))).status).toBe(422);
    expect(undoChatTaskEdit).not.toHaveBeenCalled();

    expect((await undo(app)).status).toBe(403);
    const other = await undo(app);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    const changed = await undo(app);
    expect(changed.status).toBe(422);
    expect((await errorOf(changed)).details).toEqual({ issues: [{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }] });
    expect((await undo(app)).status).toBe(409);
  });
});

const TASK_SOURCE = ChatSource.parse({
  kind: 'task',
  id: TASK_ID,
  ref: 'TASK-12',
  title: 'Review the contract',
  revision: 3,
  where: 'Work',
  body: 'Status: To do',
  excerpt: '',
  citable: true,
  localOnly: false,
  spaceIds: [],
  mentions: [],
  task: null,
});

describe('the update_task port', () => {
  const portFor = (applyChatTaskEdit: ApiCore['applyChatTaskEdit'], onEdit: (seq: number, edit: ChatTaskEdit) => void = () => undefined) =>
    chatToolPort({
      core: createTestApp({ core: { applyChatTaskEdit } }).deps.core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: 'change',
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit,
      onDocAction: () => undefined,
      onStructureAction: () => undefined,
      onDocEdit: () => undefined,
    });
  const INPUT = { ref: 'TASK-12', expectedRevision: 3, changes: { status: 'In progress' } };

  it('[api:chat-edit-routes] asks the core for the edit in the running answer, with the order and the "Local only" spaces hidden; the applied one is reported and counts 1 in the span', async () => {
    const applyChatTaskEdit = vi.fn<ApiCore['applyChatTaskEdit']>(() => Promise.resolve({ kind: 'applied', edit: EDIT, revision: 4 }));
    const seen: [number, ChatTaskEdit][] = [];
    const port = portFor(applyChatTaskEdit, (seq, edit) => seen.push([seq, edit]));
    expect(await port.updateTask(INPUT, 2)).toEqual({ kind: 'applied', edit: EDIT, revision: 4 });
    expect(applyChatTaskEdit.mock.calls[0]?.slice(1)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 2 }, INPUT, { hideLocalOnly: true }]);
    expect(seen).toEqual([[2, EDIT]]);
    const spans = tracing.spans().filter((span) => span.name === 'chat.tool');
    expect(spans.map((span) => [span.attributes['chat.tool_name'], span.attributes['chat.result_count']])).toEqual([['update_task', 1]]);
    const unchanged = portFor(() => Promise.resolve({ kind: 'unchanged', ref: 'TASK-12', revision: 3 }), (seq, edit) => seen.push([seq, edit]));
    expect(await unchanged.updateTask(INPUT, 3)).toMatchObject({ kind: 'unchanged' });
    expect(seen).toHaveLength(1);
  });

  it('[api:chat-edit-routes] each core refusal becomes the outcome of the tool; any other failure rises', async () => {
    const cases: [DomainFailure, string][] = [
      [new DomainFailure(notFound('task')), 'not_found'],
      [new DomainFailure(conflict('revision')), 'conflict'],
      [new DomainFailure(validation([{ path: ['taskId'], code: 'task_archived' }])), 'archived'],
      [new DomainFailure(validation([{ path: ['changes', 'startDate'], code: 'start_after_due' }])), 'invalid_dates'],
    ];
    for (const [error, kind] of cases) {
      expect(await portFor(() => Promise.reject(error)).updateTask(INPUT, 1)).toEqual({ kind });
    }
    for (const error of [new DomainFailure(notFound('chat_message')), new DomainFailure(conflict('idempotency')), new DomainFailure(validation([{ path: ['x'], code: 'other' }])), new Error('database down')]) {
      await expect(portFor(() => Promise.reject(error)).updateTask(INPUT, 1)).rejects.toBe(error);
    }
  });
});

describe('the edits in the parts of the answer', () => {
  function turn(): StartedChatTurn {
    const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: 'change', createdAt: NOW, context: [], feedback: null });
    return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: MESSAGE_ID, question: 'change TASK-12 to in progress', history: [], contextSources: [] };
  }

  function editCore(overrides: Partial<ApiCore> = {}) {
    const finished: FinishChatTurnInput[] = [];
    const applyChatTaskEdit = vi.fn<ApiCore['applyChatTaskEdit']>(() => Promise.resolve({ kind: 'applied', edit: EDIT, revision: 4 }));
    const core: Partial<ApiCore> = {
      startChatTurn: () => Promise.resolve(turn()),
      finishChatTurn: (_ctx, _conversationId, answerId, input) => {
        finished.push(input);
        return Promise.resolve({
          changed: true,
          message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null),
        });
      },
      readChatSource: () => Promise.resolve(TASK_SOURCE),
      applyChatTaskEdit,
      reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-21', reservedMicros: input.estimateMicros, expiresAt: '2026-11-21T12:03:00.000Z' }),
      settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
      releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
      getAiUsage: () => Promise.resolve({ day: '2026-11-21', resetsAt: '2026-11-22T03:00:00.000Z', budgets: [] }),
      ...overrides,
    };
    return { core, finished, applyChatTaskEdit };
  }

  const ask = (app: ReturnType<typeof createTestApp>['app']) =>
    app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...BEARER },
      body: JSON.stringify({ messageId: randomUUID(), text: 'change TASK-12 to in progress', context: [], provider: 'fake', model: 'fake-chat' }),
    });

  it('[api:chat-edit-routes] the fake reads the revision and edits through the core; the answer stores the task_edit part and the done event carries the edit', async () => {
    const { core, finished, applyChatTaskEdit } = editCore();
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(applyChatTaskEdit.mock.calls[0]?.slice(1, 3)).toEqual([
      { conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 },
      { ref: 'TASK-12', expectedRevision: 3, changes: { status: 'in progress' } },
    ]);
    expect(finished[0]?.parts.filter((part) => part.type === 'task_edit')).toEqual([{ type: 'task_edit', ...EDIT }]);
    const done = events.at(-1);
    expect(done?.type).toBe('done');
    expect(done?.type === 'done' ? done.message.edits : undefined).toEqual([EDIT]);
    const pills = events.flatMap((event) => (event.type === 'tool' && event.call.status !== 'running' ? [[event.call.label, event.call.kind]] : []));
    expect(pills).toEqual([
      ['Read TASK-12', 'read'],
      ['Edited TASK-12', 'write'],
    ]);
  });

  it('[api:chat-edit-routes] the loop that fails for no reason after editing still stores the edit in the parts, so it can be undone', async () => {
    const { core, finished } = editCore({ settleAiCall: () => Promise.reject(new Error('database down')) });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(events.at(-1)).toMatchObject({ type: 'failed', failure: { kind: 'internal' } });
    expect(finished[0]?.parts).toEqual([
      { type: 'text', text: '' },
      { type: 'task_edit', ...EDIT },
    ]);
  });
});
