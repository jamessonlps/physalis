import { describe, expect, it } from 'vitest';
import { ChatMessageOutput, DocVersionListItem, type ChatDocEdit } from '@physalis/contracts';
import type { ChatDocEditItem, ChatMessageData } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { ApiError } from '../core/errors';
import { toDocVersionEntry } from '../mappers/doc-versions';
import { chatDocEditOf, chatMessageOf } from '../mappers/chat';
import { undoDocEditFailureOf, undoDocEditFailureText } from '../presenters/chat-edits';
import { DOC_VERSION_BRAIN_UNDONE, DOC_VERSION_UNDONE, docVersionLabel } from '../presenters/doc-versions';
import { keysAfterChatDocEdit } from '../query-keys/chat-edits';
import { queryKeys } from '../query-keys/index';
import { readOfPages, withPageDocEdit, type ConversationPages } from './chat-pages';
import { DOC_EDIT_GIVE_UP_MS, DOC_EDIT_POLL_MS, docEditsNeedPolling, keysAfterDocEditRefusal, pendingDocEditsSignature, undoDocEdit, undoDocEditOutcome } from './chat-doc-edits';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const EDIT_ID = '019a0000-0000-7000-8000-000000000e01';
const DOC = '019a0000-0000-7000-8000-000000000e02';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';

const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

function recordingClient(...replies: Response[]) {
  const calls: { method: string; url: string; body: unknown; key: string | null }[] = [];
  let keys = 0;
  const api = createApiClient({
    createKey: () => `key-${String((keys += 1))}`,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      calls.push({ method: init?.method ?? 'GET', url: urlOf(input), body: init?.body, key: new Headers(init?.headers).get('Idempotency-Key') });
      const reply = replies.shift();
      return reply === undefined ? Promise.reject(new Error('request beyond what was expected')) : Promise.resolve(reply);
    },
  });
  return { api, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const errorBody = (code: string, details: unknown) => ({ error: { code, message: 'x', traceId: TRACE, details } });
const refusal = (code: string) => json(422, errorBody('validation', { issues: [{ path: ['editId'], code }] }));

const EDIT: ChatDocEdit = { editId: EDIT_ID, docId: DOC, ref: 'DOC-3', title: 'Q4 plan', docState: 'active', edit: { status: 'applied' }, undo: null };
const CARD: ChatDocEditItem = { editId: EDIT_ID, docId: DOC, ref: 'DOC-3', title: 'Q4 plan', docState: 'active', edit: { status: 'applied' }, undo: null };

const answer = (docEdits: ChatDocEditItem[], id = 'm-1'): ChatMessageData => ({ id, role: 'assistant', status: 'done', markdown: 'I edited it.', createdAt: '2026-11-30T12:00:00-03:00', docEdits });

describe('[web-api:brain-revert-client] the undo of the Brain doc edit in the web', () => {
  it('[web-api:brain-revert-client] the POST goes to the undo of the card, with no body and with a key, and returns the card with the undo on its way', async () => {
    const { api, calls } = recordingClient(json(200, { edit: { ...EDIT, undo: { status: 'pending', restored: 2, kept: 1 } } }));
    const card = await undoDocEdit(api, WS, CONVERSATION, MESSAGE, EDIT_ID);
    expect(card).toEqual({ ...CARD, undo: { status: 'pending', restored: 2, kept: 1 } });
    expect(calls).toEqual([
      {
        method: 'POST',
        url: `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${MESSAGE}/doc-edits/${EDIT_ID}/undo`,
        body: undefined,
        key: 'key-1',
      },
    ]);
  });

  it('[web-api:brain-revert-client] the outcome never rejects: each refusal of the core becomes its reason and its sentence', async () => {
    const cases: [Response, string][] = [
      [refusal('edit_changed_after'), "The text changed after this edit. Check the doc's history."],
      [refusal('edit_not_applied'), 'There is nothing to undo in this edit.'],
      [refusal('edit_already_undone'), 'This edit was already undone.'],
      [json(404, errorBody('not_found', { resource: 'doc' })), "The doc or this edit is no longer available. Check the doc's history."],
      [refusal('other_code'), "Couldn't undo right now. Try again."],
    ];
    for (const [reply, sentence] of cases) {
      const { api } = recordingClient(reply);
      const outcome = await undoDocEditOutcome(api, WS, CONVERSATION, MESSAGE, EDIT_ID);
      if (outcome.ok) throw new Error('should fail');
      expect(undoDocEditFailureText(outcome), sentence).toBe(sentence);
    }
    const { api } = recordingClient(json(200, { edit: { ...EDIT, undo: { status: 'pending', restored: 1, kept: 0 } } }));
    expect(await undoDocEditOutcome(api, WS, CONVERSATION, MESSAGE, EDIT_ID)).toEqual({ ok: true, edit: { ...CARD, undo: { status: 'pending', restored: 1, kept: 0 } } });
  });

  it('[web-api:brain-revert-client] a failure that is not of the API is the generic one, with no trace; another one of the API keeps its trace', () => {
    expect(undoDocEditFailureOf(new Error('network'))).toEqual({ reason: 'failed', traceId: null });
    expect(undoDocEditFailureOf(new ApiError({ kind: 'forbidden', status: 403, traceId: TRACE }))).toEqual({ reason: 'failed', traceId: TRACE });
  });

  it('[web-api:brain-revert-client] the card from the contract in each state of the edit and of the undo', () => {
    expect(chatDocEditOf({ ...EDIT, edit: { status: 'pending' } }).edit).toEqual({ status: 'pending' });
    expect(chatDocEditOf(EDIT)).toEqual(CARD);
    expect(chatDocEditOf({ ...EDIT, edit: { status: 'failed', code: 'ambiguous_match' } }).edit).toEqual({ status: 'failed', code: 'ambiguous_match' });
    expect(chatDocEditOf({ ...EDIT, undo: { status: 'applied', restored: 1, kept: 1 } }).undo).toEqual({ status: 'applied', restored: 1, kept: 1 });
    expect(chatDocEditOf({ ...EDIT, docState: 'trash', undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 } })).toMatchObject({
      docState: 'trash',
      undo: { status: 'failed', code: 'doc_not_found', restored: 1, kept: 0 },
    });
  });

  it('[web-api:brain-revert-client] the message of the answer carries the cards; without them it has no docEdits', () => {
    const message = ChatMessageOutput.parse({ id: MESSAGE, role: 'assistant', status: 'done', markdown: 'I edited it.', createdAt: '2026-11-30T15:00:00.000Z', model: 'fake-chat', unsupportedClaims: 0, feedback: null, docEdits: [EDIT] });
    expect(chatMessageOf(message, { workspaceId: WS }).docEdits).toEqual([CARD]);
    expect(chatMessageOf({ ...message, docEdits: undefined }, { workspaceId: WS })).not.toHaveProperty('docEdits');
  });

  it('[web-api:brain-revert-client] the page changes only the card asked for, on the answer that carries it', () => {
    const other: ChatDocEditItem = { ...CARD, editId: 'other', ref: 'DOC-4' };
    const plain: ChatMessageData = { id: 'm-2', role: 'assistant', status: 'done', markdown: 'Ok.', createdAt: '2026-11-30T12:01:00-03:00' };
    const data: ConversationPages = {
      pages: [{ conversation: { id: CONVERSATION, title: 'Docs', messages: [answer([CARD, other]), plain] }, selection: null, earlierCursor: null, failures: {} }],
      pageParams: [null],
    };
    const undoing: ChatDocEditItem = { ...CARD, undo: { status: 'pending', restored: 1, kept: 0 } };
    expect(readOfPages(withPageDocEdit(data, 'm-1', undoing))?.conversation.messages[0]?.docEdits).toEqual([undoing, other]);
    expect(readOfPages(withPageDocEdit(data, 'm-2', undoing))?.conversation.messages[1]).not.toHaveProperty('docEdits');
    expect(withPageDocEdit(undefined, 'm-1', undoing)).toBeUndefined();
  });

  it('[web-api:brain-revert-client] the signature of the cards on their way: the edit or the undo in the queue count; a card of a doc that left does not', () => {
    expect(pendingDocEditsSignature([answer([CARD])])).toBe('');
    expect(pendingDocEditsSignature([answer([{ ...CARD, edit: { status: 'pending' } }])])).toBe(`${EDIT_ID}:pending:`);
    expect(pendingDocEditsSignature([answer([{ ...CARD, undo: { status: 'pending', restored: 1, kept: 0 } }])])).toBe(`${EDIT_ID}:applied:pending`);
    expect(pendingDocEditsSignature([answer([{ ...CARD, undo: { status: 'applied', restored: 1, kept: 0 } }])])).toBe('');
    for (const docState of ['archived', 'trash', 'gone'] as const) expect(pendingDocEditsSignature([answer([{ ...CARD, docState, edit: { status: 'pending' } }])]), docState).toBe('');
    expect(pendingDocEditsSignature([{ id: 'q', role: 'user', markdown: 'Oi', createdAt: '2026-11-30T12:00:00-03:00' }])).toBe('');
  });

  it('[web-api:brain-revert-client] the re-read: on while a card is on its way, off with nothing on its way or after the ceiling with the same set', () => {
    const pending = [answer([{ ...CARD, edit: { status: 'pending' } }])];
    expect(DOC_EDIT_POLL_MS).toBe(1_000);
    expect(DOC_EDIT_GIVE_UP_MS).toBe(60_000);
    expect(docEditsNeedPolling(pending, null, 5_000)).toBe(true);
    expect(docEditsNeedPolling(pending, 1_000, 1_000 + DOC_EDIT_GIVE_UP_MS - 1)).toBe(true);
    expect(docEditsNeedPolling(pending, 1_000, 1_000 + DOC_EDIT_GIVE_UP_MS)).toBe(false);
    expect(docEditsNeedPolling([answer([CARD])], null, 5_000)).toBe(false);
    expect(pendingDocEditsSignature(pending)).not.toBe(pendingDocEditsSignature([answer([{ ...CARD, undo: { status: 'pending', restored: 1, kept: 0 } }])]));
  });

  it('[web-api:brain-revert-client] the version of the undo with the Brain origin is "Undid Brain\'s edit"; the session and no origin stay', () => {
    expect(docVersionLabel({ source: 'undo', authors: [], origin: { kind: 'brain' } })).toBe(DOC_VERSION_BRAIN_UNDONE);
    expect(DOC_VERSION_BRAIN_UNDONE).toBe("Undid Brain's edit");
    expect(docVersionLabel({ source: 'undo', authors: [], origin: { kind: 'session', sessionName: 'Notes' } })).toBe('Undid the work period of Notes');
    expect(docVersionLabel({ source: 'undo', authors: [], origin: { kind: 'restore', createdAt: '2026-11-30T12:00:00.000Z' } })).toBe(DOC_VERSION_UNDONE);
    expect(docVersionLabel({ source: 'undo', authors: [], origin: { kind: 'none' } })).toBe(DOC_VERSION_UNDONE);
    const self = '00000000-0000-4000-8000-000000000101';
    const entry = toDocVersionEntry(
      DocVersionListItem.parse({
        id: '00000000-0000-4000-8000-000000000801',
        seq: 4,
        via: 'undo',
        authors: [{ id: self, name: 'John', kind: 'user' }],
        createdAt: '2026-11-30T12:00:00.000Z',
        updatedAt: '2026-11-30T12:00:00.000Z',
        summary: { added: 1, removed: 0, changed: 0 },
        origin: { kind: 'brain', conversationId: CONVERSATION, messageId: MESSAGE },
        current: true,
      }),
      self,
    );
    expect(entry.label).toBe("Undid Brain's edit");
  });

  it('[web-api:brain-revert-client] the keys after the undo: the conversation, the docs, the versions of the doc and the open doc', () => {
    expect(keysAfterChatDocEdit(WS, CONVERSATION, 'DOC-3')).toEqual([
      queryKeys.chatConversation(WS, CONVERSATION),
      queryKeys.docs(WS),
      queryKeys.docVersions(WS, 'DOC-3'),
      queryKeys.doc(WS, 'DOC-3'),
    ]);
  });

  it('[web-api:brain-revert-client] a refusal of the core re-reads the conversation (the card as it is, as when another tab already undid it); the generic failure re-reads nothing', async () => {
    const { api } = recordingClient(refusal('edit_already_undone'), json(404, errorBody('not_found', { resource: 'chat_message' })));
    const alreadyUndone = await undoDocEditOutcome(api, WS, CONVERSATION, MESSAGE, EDIT_ID);
    const gone = await undoDocEditOutcome(api, WS, CONVERSATION, MESSAGE, EDIT_ID);
    if (alreadyUndone.ok || gone.ok) throw new Error('should fail');
    expect(keysAfterDocEditRefusal(WS, CONVERSATION, alreadyUndone)).toEqual([queryKeys.chatConversation(WS, CONVERSATION)]);
    expect(keysAfterDocEditRefusal(WS, CONVERSATION, gone)).toEqual([queryKeys.chatConversation(WS, CONVERSATION)]);
    for (const failure of [{ reason: 'changed-after' }, { reason: 'not-applied' }] as const) {
      expect(keysAfterDocEditRefusal(WS, CONVERSATION, failure)).toEqual([queryKeys.chatConversation(WS, CONVERSATION)]);
    }
    expect(keysAfterDocEditRefusal(WS, CONVERSATION, { reason: 'failed', traceId: TRACE })).toEqual([]);
  });
});
