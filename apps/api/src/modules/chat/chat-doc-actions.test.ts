import { CHAT_EDIT_CHANGED_AFTER, ChatDocListItem, ChatMessageOutput, conflict, ErrorResponse, forbidden, notFound, validation, type ChatDocAction } from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, MCP_TOKEN_TEXT, ORIGIN, USER, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { installTracing } from '../../../test-kit/tracing.ts';
import { docActionParts } from './stream.ts';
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
const ACTION_ID = randomUUID();
const DOC_ID = randomUUID();
const NOW = '2026-11-27T12:00:00.000Z';
const URL = `/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/doc-actions/${ACTION_ID}/undo`;
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;

const ACTION: ChatDocAction = { actionId: ACTION_ID, docId: DOC_ID, ref: 'DOC-3', title: 'Minutes', action: 'archive', state: 'applied', docState: 'archived' };

const undo = (app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string> = { ...BEARER, 'Idempotency-Key': 'key-1' }, url = URL) =>
  app.request(url, { method: 'POST', headers });

describe('the route that undoes a doc action of the Brain', () => {
  it('[api:brain-doc-actions] returns the undone action, passes the ids and the key to the core and marks the repeat', async () => {
    const undone = { action: { ...ACTION, state: 'undone', docState: 'active' } } as const;
    const undoChatDocAction = vi
      .fn<ApiCore['undoChatDocAction']>()
      .mockResolvedValueOnce({ response: undone, replayed: false })
      .mockResolvedValueOnce({ response: undone, replayed: true });
    const { app } = createTestApp({ core: { undoChatDocAction } });

    const first = await undo(app);
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual(undone);
    expect(first.headers.get('Idempotency-Replayed')).toBeNull();
    expect(undoChatDocAction.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, ACTION_ID, 'key-1']);
    expect(undoChatDocAction.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
    expect((await undo(app)).headers.get('Idempotency-Replayed')).toBe('true');
  });

  it('[api:brain-doc-actions] the codes: 401 without a session and with the MCP token, 403 for an agent, 404 for another person, 422 for a later change, 409 for a reused key; an invalid id and a missing key never reach the core', async () => {
    const undoChatDocAction = vi
      .fn<ApiCore['undoChatDocAction']>()
      .mockRejectedValueOnce(new DomainFailure(forbidden()))
      .mockRejectedValueOnce(new DomainFailure(notFound('conversation')))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }])))
      .mockRejectedValueOnce(new DomainFailure(conflict('idempotency')));
    const { app } = createTestApp({ core: { undoChatDocAction } });

    expect((await undo(app, { Origin: ORIGIN, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { Authorization: `Bearer ${MCP_TOKEN_TEXT}`, 'Idempotency-Key': 'k' })).status).toBe(401);
    expect((await undo(app, { ...BEARER })).status).toBe(422);
    expect((await undo(app, { ...BEARER, 'Idempotency-Key': 'k' }, URL.replace(ACTION_ID, 'not-a-uuid'))).status).toBe(422);
    expect(undoChatDocAction).not.toHaveBeenCalled();

    expect((await undo(app)).status).toBe(403);
    const other = await undo(app);
    expect(other.status).toBe(404);
    expect((await errorOf(other)).details).toEqual({ resource: 'conversation' });
    const changed = await undo(app);
    expect(changed.status).toBe(422);
    expect((await errorOf(changed)).details).toEqual({ issues: [{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }] });
    expect((await undo(app)).status).toBe(409);
  });
});

describe('the doc action and list_docs ports', () => {
  const portFor = (core: Partial<ApiCore>, onDocAction: (seq: number, action: ChatDocAction) => void = () => undefined) =>
    chatToolPort({
      core: createTestApp({ core }).deps.core,
      context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
      hideLocalOnly: true,
      question: 'archive',
      userId: USER.id,
      here: null,
      conversationId: CONVERSATION_ID,
      answerId: MESSAGE_ID,
      onEdit: () => undefined,
      onDocAction,
      onStructureAction: () => undefined,
      onDocEdit: () => undefined,
    });

  it('[api:brain-doc-actions] docAction asks the core with the answer, the order, the ref and the action, reports the card and opens chat.tool with the tool name', async () => {
    const applyChatDocAction = vi.fn<ApiCore['applyChatDocAction']>(() => Promise.resolve({ kind: 'applied', action: ACTION }));
    const seen: [number, ChatDocAction][] = [];
    const port = portFor({ applyChatDocAction }, (seq, action) => seen.push([seq, action]));
    for (const [action, seq] of [['archive', 1], ['delete', 2], ['restore', 3], ['restore_from_trash', 4]] as const) {
      expect(await port.docAction(action, 'DOC-3', seq)).toEqual({ kind: 'applied', action: ACTION });
    }
    expect(applyChatDocAction.mock.calls[0]?.slice(1)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 }, { ref: 'DOC-3', action: 'archive' }, { hideLocalOnly: true }]);
    expect(seen.map(([seq]) => seq)).toEqual([1, 2, 3, 4]);
    const spans = tracing.spans().filter((span) => span.name === 'chat.tool');
    expect(spans.map((span) => [span.attributes['chat.tool_name'], span.attributes['chat.result_count']])).toEqual([
      ['archive_doc', 1],
      ['delete_doc', 1],
      ['restore_doc', 1],
      ['restore_doc_from_trash', 1],
    ]);
  });

  it('[api:brain-doc-actions] each refusal of the person becomes the outcome of the tool, without reporting; any other failure rises', async () => {
    const cases: [DomainFailure, string][] = [
      [new DomainFailure(notFound('doc')), 'not_found'],
      [new DomainFailure(validation([{ path: ['doc'], code: 'doc_archived' }])), 'already_archived'],
      [new DomainFailure(validation([{ path: ['doc'], code: 'not_archived' }])), 'not_archived'],
      [new DomainFailure(validation([{ path: ['doc'], code: 'not_in_trash' }])), 'not_in_trash'],
      [new DomainFailure(validation([{ path: ['x'], code: 'other' }, { path: ['doc'], code: 'location_archived' }])), 'location_archived'],
    ];
    const seen: unknown[] = [];
    for (const [error, kind] of cases) {
      expect(await portFor({ applyChatDocAction: () => Promise.reject(error) }, (...args) => seen.push(args)).docAction('archive', 'DOC-3', 1)).toEqual({ kind });
    }
    expect(seen).toEqual([]);
    expect(tracing.spans().filter((span) => span.name === 'chat.tool').map((span) => span.attributes['chat.result_count'])).toEqual([0, 0, 0, 0, 0]);
    for (const error of [new DomainFailure(notFound('chat_message')), new DomainFailure(conflict('idempotency')), new DomainFailure(validation([{ path: ['x'], code: 'other' }])), new Error('database down')]) {
      await expect(portFor({ applyChatDocAction: () => Promise.reject(error) }).docAction('delete', 'DOC-3', 1)).rejects.toBe(error);
    }
  });

  it('[api:brain-doc-actions] listDocs reads the core with the input and the "Local only" rule, and counts the docs in the span', async () => {
    const item = ChatDocListItem.parse({ ref: 'DOC-3', title: 'Minutes', state: 'trash', updatedAt: NOW, archivedAt: null, deletedAt: NOW, daysLeft: 30 });
    const listChatDocs = vi.fn<ApiCore['listChatDocs']>(() => Promise.resolve([item]));
    const port = portFor({ listChatDocs });
    expect(await port.listDocs({ state: 'trash', limit: 20 })).toEqual([item]);
    expect(listChatDocs.mock.calls[0]?.slice(1)).toEqual([{ state: 'trash', limit: 20 }, { hideLocalOnly: true }]);
    expect(tracing.spans().find((span) => span.name === 'chat.tool')?.attributes).toMatchObject({ 'chat.tool_name': 'list_docs', 'chat.result_count': 1 });
  });
});

describe('the doc actions in the parts of the answer', () => {
  function turn(): StartedChatTurn {
    const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: 'archive', createdAt: NOW, context: [], feedback: null });
    return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: MESSAGE_ID, question: 'archive DOC-3', history: [], contextSources: [] };
  }

  function actionCore(overrides: Partial<ApiCore> = {}) {
    const finished: FinishChatTurnInput[] = [];
    const applyChatDocAction = vi.fn<ApiCore['applyChatDocAction']>(() => Promise.resolve({ kind: 'applied', action: ACTION }));
    const core: Partial<ApiCore> = {
      startChatTurn: () => Promise.resolve(turn()),
      finishChatTurn: (_ctx, _conversationId, answerId, input) => {
        finished.push(input);
        return Promise.resolve({
          changed: true,
          message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null),
        });
      },
      applyChatDocAction,
      reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-27', reservedMicros: input.estimateMicros, expiresAt: '2026-11-27T12:03:00.000Z' }),
      settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
      releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
      getAiUsage: () => Promise.resolve({ day: '2026-11-27', resetsAt: '2026-11-28T03:00:00.000Z', budgets: [] }),
      ...overrides,
    };
    return { core, finished, applyChatDocAction };
  }

  const ask = (app: ReturnType<typeof createTestApp>['app']) =>
    app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...BEARER },
      body: JSON.stringify({ messageId: randomUUID(), text: 'archive DOC-3', context: [], provider: 'fake', model: 'fake-chat' }),
    });

  it('[api:brain-doc-actions] the fake archives through the core; the answer stores the doc_action part and the done event carries the card', async () => {
    const { core, finished, applyChatDocAction } = actionCore();
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(applyChatDocAction.mock.calls[0]?.slice(1, 3)).toEqual([{ conversationId: CONVERSATION_ID, messageId: MESSAGE_ID, seq: 1 }, { ref: 'DOC-3', action: 'archive' }]);
    expect(finished[0]?.parts.filter((part) => part.type === 'doc_action')).toEqual([{ type: 'doc_action', ...ACTION }]);
    const done = events.at(-1);
    expect(done?.type === 'done' ? done.message.docActions : undefined).toEqual([ACTION]);
    expect(events.flatMap((event) => (event.type === 'tool' && event.call.status !== 'running' ? [[event.call.label, event.call.kind]] : []))).toEqual([['Archived DOC-3', 'write']]);
  });

  it('[api:brain-doc-actions] the loop that fails for no reason after an action still stores it in the parts, so it can be undone', async () => {
    const { core, finished } = actionCore({ settleAiCall: () => Promise.reject(new Error('database down')) });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(events.at(-1)).toMatchObject({ type: 'failed', failure: { kind: 'internal' } });
    expect(finished[0]?.parts).toEqual([
      { type: 'text', text: '' },
      { type: 'doc_action', ...ACTION },
    ]);
    expect(docActionParts([])).toEqual([]);
  });
});
