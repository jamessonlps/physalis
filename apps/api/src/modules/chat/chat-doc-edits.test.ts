import { CHAT_EDIT_ALREADY_UNDONE, CHAT_EDIT_CHANGED_AFTER, CHAT_EDIT_NOT_APPLIED, ChatDocEdit, ChatMessageOutput, ChatSource, DocOperationId, ErrorResponse, notFound, validation } from '@physalis/contracts';
import { DomainFailure, messageOutputOf, type ApiCore, type FinishChatTurnInput, type StartedChatTurn } from '@physalis/core';
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { readSse } from '../../../test-kit/chat-kit.ts';
import { ACTOR_ID, BEARER, createTestApp, USER, WORKSPACE_ID } from '../../../test-kit/fake-core.ts';
import { docEditParts } from './stream.ts';
import { chatToolPort } from './tools.ts';

const CONVERSATION_ID = randomUUID();
const MESSAGE_ID = randomUUID();
const EDIT_ID = randomUUID();
const DOC_ID = randomUUID();
const NOW = '2026-11-30T12:00:00.000Z';
const URL = `/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages/${MESSAGE_ID}/doc-edits/${EDIT_ID}/undo`;
const errorOf = async (response: Response) => ErrorResponse.parse(await response.json()).error;

const CARD = ChatDocEdit.parse({ editId: EDIT_ID, docId: DOC_ID, ref: 'DOC-3', title: 'Q4 plan', docState: 'active', edit: { status: 'pending' }, undo: null });
const UNDONE = { edit: { ...CARD, edit: { status: 'applied' }, undo: { status: 'pending', restored: 1, kept: 1 } } } as const;

const undo = (app: ReturnType<typeof createTestApp>['app'], headers: Record<string, string> = { ...BEARER, 'Idempotency-Key': 'key-1' }) => app.request(URL, { method: 'POST', headers });

const portFor = (core: Partial<ApiCore>, onDocEdit: (seq: number, edit: ChatDocEdit) => void) =>
  chatToolPort({
    core: createTestApp({ core }).deps.core,
    context: { workspaceId: WORKSPACE_ID, actorId: ACTOR_ID },
    hideLocalOnly: true,
    question: 'delete',
    userId: USER.id,
    here: null,
    conversationId: CONVERSATION_ID,
    answerId: MESSAGE_ID,
    onEdit: () => undefined,
    onDocAction: () => undefined,
    onStructureAction: () => undefined,
    onDocEdit,
  });

const INPUT = { ref: 'DOC-3', edits: [{ oldText: 'P.', newText: '' }] };

describe('[api:brain-revert-routes] the undo route and the card of the Brain doc edit', () => {
  it('[api:brain-revert-routes] the route calls the core with the conversation, the message, the card and the key, and returns the card', async () => {
    const undoChatDocEdit = vi.fn<ApiCore['undoChatDocEdit']>().mockResolvedValueOnce({ response: UNDONE, replayed: false });
    const { app } = createTestApp({ core: { undoChatDocEdit } });
    const response = await undo(app);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(UNDONE);
    expect(response.headers.get('Idempotency-Replayed')).toBeNull();
    expect(undoChatDocEdit.mock.calls[0]?.slice(1)).toEqual([CONVERSATION_ID, MESSAGE_ID, EDIT_ID, 'key-1']);
    expect(undoChatDocEdit.mock.calls[0]?.[0]).toMatchObject({ workspaceId: WORKSPACE_ID, actorId: ACTOR_ID });
  });

  it('[api:brain-revert-routes] without Idempotency-Key the route refuses before calling the core', async () => {
    const undoChatDocEdit = vi.fn<ApiCore['undoChatDocEdit']>();
    const { app } = createTestApp({ core: { undoChatDocEdit } });
    expect((await undo(app, { ...BEARER })).status).toBe(422);
    expect(undoChatDocEdit).not.toHaveBeenCalled();
  });

  it('[api:brain-revert-routes] the repeat carries Idempotency-Replayed, and the refusals keep their code on editId', async () => {
    const undoChatDocEdit = vi
      .fn<ApiCore['undoChatDocEdit']>()
      .mockResolvedValueOnce({ response: UNDONE, replayed: true })
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_ALREADY_UNDONE }])))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_NOT_APPLIED }])))
      .mockRejectedValueOnce(new DomainFailure(validation([{ path: ['editId'], code: CHAT_EDIT_CHANGED_AFTER }])))
      .mockRejectedValueOnce(new DomainFailure(notFound('doc')));
    const { app } = createTestApp({ core: { undoChatDocEdit } });
    expect((await undo(app)).headers.get('Idempotency-Replayed')).toBe('true');
    for (const code of [CHAT_EDIT_ALREADY_UNDONE, CHAT_EDIT_NOT_APPLIED, CHAT_EDIT_CHANGED_AFTER]) {
      const refused = await undo(app);
      expect(refused.status).toBe(422);
      expect((await errorOf(refused)).details).toEqual({ issues: [{ path: ['editId'], code }] });
    }
    const gone = await undo(app);
    expect(gone.status).toBe(404);
    expect((await errorOf(gone)).details).toEqual({ resource: 'doc' });
  });

  it('[api:brain-revert-routes] the editDoc of the port reports the card on queued, and not on unchanged nor on the refusals', async () => {
    const applyChatDocEdit = vi
      .fn<ApiCore['applyChatDocEdit']>()
      .mockResolvedValueOnce({ kind: 'queued', ref: 'DOC-3', title: 'Q4 plan', operationId: DocOperationId.parse(randomUUID()), edit: CARD })
      .mockResolvedValueOnce({ kind: 'unchanged', ref: 'DOC-3', title: 'Q4 plan' })
      .mockResolvedValueOnce({ kind: 'text_not_found', ref: 'DOC-3' })
      .mockRejectedValueOnce(new DomainFailure(notFound('doc')));
    const seen: [number, ChatDocEdit][] = [];
    const port = portFor({ applyChatDocEdit }, (seq, edit) => seen.push([seq, edit]));
    expect(await port.editDoc(INPUT, 2)).toEqual({ kind: 'applied', ref: 'DOC-3', title: 'Q4 plan' });
    expect(await port.editDoc(INPUT, 3)).toEqual({ kind: 'no_change' });
    expect(await port.editDoc(INPUT, 4)).toEqual({ kind: 'text_not_found' });
    expect(await port.editDoc(INPUT, 5)).toEqual({ kind: 'not_found' });
    expect(seen).toEqual([[2, CARD]]);
  });
});

describe('the doc edits in the parts of the answer', () => {
  const DOC = ChatSource.parse({
    kind: 'doc',
    id: DOC_ID,
    ref: 'DOC-3',
    title: 'Q4 plan',
    revision: 1,
    where: 'Work',
    body: 'A.\n\nP.\n\nB.',
    excerpt: 'A.',
    citable: true,
    localOnly: false,
    spaceIds: [],
    mentions: [],
    task: null,
  });

  function turn(): StartedChatTurn {
    const userMessage = ChatMessageOutput.parse({ id: randomUUID(), role: 'user', status: null, markdown: 'delete', createdAt: NOW, context: [], feedback: null });
    return { kind: 'started', conversationId: CONVERSATION_ID, userMessage, assistantMessageId: MESSAGE_ID, question: 'Delete "P." from DOC-3', history: [], contextSources: [] };
  }

  function editCore(overrides: Partial<ApiCore> = {}) {
    const finished: FinishChatTurnInput[] = [];
    const core: Partial<ApiCore> = {
      startChatTurn: () => Promise.resolve(turn()),
      finishChatTurn: (_ctx, _conversationId, answerId, input) => {
        finished.push(input);
        return Promise.resolve({
          changed: true,
          message: messageOutputOf({ id: answerId, role: 'assistant', status: input.status, seq: 2, parts: input.parts, createdAt: new Date(NOW), provider: 'fake', model: 'fake-chat', errorCode: input.errorCode }, null),
        });
      },
      readChatSource: () => Promise.resolve(DOC),
      applyChatDocEdit: () => Promise.resolve({ kind: 'queued', ref: 'DOC-3', title: 'Q4 plan', operationId: DocOperationId.parse(randomUUID()), edit: CARD }),
      reserveAiCall: (_ctx, input) => Promise.resolve({ usageId: input.callId, provider: input.provider, day: '2026-11-30', reservedMicros: input.estimateMicros, expiresAt: '2026-11-30T12:03:00.000Z' }),
      settleAiCall: (_ctx, usageId, input) => Promise.resolve({ usageId, state: 'settled', chargedMicros: input.costMicros }),
      releaseAiCall: (_ctx, usageId) => Promise.resolve({ usageId, state: 'released' }),
      getAiUsage: () => Promise.resolve({ day: '2026-11-30', resetsAt: '2026-12-01T03:00:00.000Z', budgets: [] }),
      ...overrides,
    };
    return { core, finished };
  }

  const ask = (app: ReturnType<typeof createTestApp>['app']) =>
    app.request(`/workspaces/${WORKSPACE_ID}/chat/conversations/${CONVERSATION_ID}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...BEARER },
      body: JSON.stringify({ messageId: randomUUID(), text: 'Delete "P." from DOC-3', context: [], provider: 'fake', model: 'fake-chat' }),
    });

  it('[api:brain-revert-routes] the stream writes the doc_edit part after the other parts, and the done event carries the card', async () => {
    const { core, finished } = editCore();
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    const parts = finished[0]?.parts ?? [];
    expect(parts.at(-1)).toEqual({ type: 'doc_edit', ...CARD });
    expect(parts.filter((part) => part.type === 'doc_edit')).toHaveLength(1);
    const done = events.at(-1);
    expect(done?.type === 'done' ? done.message.docEdits : undefined).toEqual([CARD]);
  });

  it('[api:brain-revert-routes] with no result (the loop failed after the queued edit), the stream still writes the doc_edit part', async () => {
    const { core, finished } = editCore({ settleAiCall: () => Promise.reject(new Error('database down')) });
    const { app } = createTestApp({ core });
    const { events } = await readSse(await ask(app));
    expect(events.at(-1)).toMatchObject({ type: 'failed', failure: { kind: 'internal' } });
    expect(finished[0]?.parts).toEqual([
      { type: 'text', text: '' },
      { type: 'doc_edit', ...CARD },
    ]);
    expect(docEditParts([])).toEqual([]);
  });
});
