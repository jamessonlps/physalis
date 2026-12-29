import { it, expect, describe } from 'vitest';
import { HierarchyOutput, type ChatDocAction, ListSessionWritesOutput, SessionWrite, UndoAgentSessionPreview, UndoDoc } from '@physalis/contracts';
import type { ChatDocActionItem, ChatMessageData } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { actorDirectory } from '../mappers/actors';
import { hierarchyIndex } from '../mappers/hierarchy';
import { chatDocActionOf, chatMessageOf } from '../mappers/chat';
import { sessionTotalsOf, toSessionChange } from '../mappers/session-writes';
import { toUndoItems, undoableCount } from '../mappers/undo';
import { undoDocActionFailureText } from '../presenters/chat-edits';
import type { SessionWritesContext } from '../presenters/session-writes';
import { undoDocPhrase, undoPhrase } from '../presenters/undo';
import { keysAfterChatAnswer } from '../query-keys/chat-conversation';
import { keysAfterChatDocAction } from '../query-keys/chat-edits';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByDocLeave } from '../query-keys/trash';
import { readOfPages, withPageDocAction, type ConversationPages } from './chat-pages';
import { undoDocAction, undoDocActionOutcome } from './chat-doc-actions';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const ACTION_ID = '019a0000-0000-7000-8000-000000000d01';
const DOC = '019a0000-0000-7000-8000-000000000d02';
const SESSION = '019a0000-0000-7000-8000-000000000d03';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-11-27T12:00:00.000Z';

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

const ACTION: ChatDocAction = { actionId: ACTION_ID, docId: DOC, ref: 'DOC-4', title: 'October minutes', action: 'archive', state: 'applied', docState: 'archived' };

function write(operation: SessionWrite['operation']): SessionWrite {
  return SessionWrite.parse({
    id: '019a0000-0000-7000-8000-000000000d10',
    operation,
    createdAt: AT,
    target: { kind: 'doc', id: DOC, ref: 'DOC-4', name: 'October minutes', spaceId: null, folderId: null, listId: null },
    changes: [],
    move: null,
  });
}

const HIERARCHY = HierarchyOutput.parse({ spaces: [] });
const CONTEXT: SessionWritesContext = { hierarchy: HIERARCHY, index: hierarchyIndex(HIERARCHY), actors: actorDirectory([], null) };

describe('[web-api:agent-doc-lifecycle] the doc lifecycle of the agents in the web', () => {
  it('[web-api:agent-doc-lifecycle] the four writes of the session: archived, sent to the Trash and restored (from where in the detail), counted in the totals', () => {
    const change = (operation: SessionWrite['operation']) => toSessionChange(write(operation), CONTEXT);
    expect(change('archive_doc')).toMatchObject({ kind: 'doc', action: 'archived', ref: 'DOC-4', detail: null });
    expect(change('delete_doc')).toMatchObject({ action: 'trashed', detail: null });
    expect(change('restore_doc')).toMatchObject({ action: 'restored', detail: 'from Archived' });
    expect(change('restore_doc_from_trash')).toMatchObject({ action: 'restored', detail: 'from Trash' });
    const page = ListSessionWritesOutput.parse({
      items: [],
      nextCursor: null,
      totals: [
        { operation: 'archive_doc', count: 2 },
        { operation: 'delete_doc', count: 1 },
        { operation: 'restore_doc', count: 1 },
        { operation: 'restore_doc_from_trash', count: 3 },
      ],
    });
    expect(sessionTotalsOf([page])).toEqual({ created: 0, updated: 0, commented: 0, renamed: 0, archived: 2, trashed: 1, restored: 4, moved: 0 });
  });

  it('[web-api:agent-doc-lifecycle] the session undo: each doc case with its sentence and group, the doc deleted for good with no id, and the task sent to the Trash after the session', () => {
    const doc = (effect: UndoDoc['effect'], reason: UndoDoc['reason'], extra: Record<string, unknown> = {}): UndoDoc => UndoDoc.parse({ docId: DOC, ref: 'DOC-4', title: 'October minutes', effect, reason, ...extra });
    const preview = UndoAgentSessionPreview.parse({
      sessionId: SESSION,
      items: [{ itemId: DOC, ref: 'TASK-9', title: 'Review it', effect: 'preserve', reason: 'deleted_after_session', detail: null }],
      comments: [],
      docs: [
        doc('restore', 'archived_by_session'),
        doc('restore', 'deleted_by_session'),
        doc('archive', 'restored_by_session'),
        doc('delete', 'restored_by_session'),
        doc('preserve', 'changed_after_session'),
        doc('preserve', 'deleted_after_session'),
        doc('preserve', 'doc_gone', { docId: null, title: 'DOC-4' }),
        doc('conflict', 'doc_gone', { detail: { kind: 'attachment', name: 'minutes.pdf' } }),
        doc('archive', 'created_by_session'),
      ],
      containers: [],
      renames: [],
      moves: [],
      alreadyUndone: 0,
    });
    const items = toUndoItems(preview);
    expect(items.map((item) => [item.kind, item.variant, item.effect, item.detail])).toEqual([
      ['task', undefined, 'preserve', 'Deleted after the period: stays in Trash.'],
      ['doc', 'lifecycle', 'restore', 'Comes back from Archived.'],
      ['doc', 'lifecycle', 'restore', 'Comes back from Trash.'],
      ['doc', 'lifecycle', 'archive', 'Restored in this period: goes back to Archived.'],
      ['doc', 'lifecycle', 'delete', 'Restored in this period: goes back to Trash.'],
      ['doc', 'lifecycle', 'preserve', 'Stays as is: changed after the period.'],
      ['doc', 'lifecycle', 'preserve', 'Stays in Trash: it was deleted after the period.'],
      ['doc', 'lifecycle', 'preserve', 'Left out: it was deleted permanently.'],
      [undefined, undefined, 'conflict', undoPhrase('doc_gone')],
      ['doc', undefined, 'archive', 'Created in this period: will be archived, with its text.'],
    ]);
    expect(items[7]).toMatchObject({ ref: 'DOC-4', title: 'DOC-4' });
    expect(undoableCount(preview)).toBe(5);
    expect(undoDocPhrase(doc('preserve', 'doc_text_kept'))).toBe(undoPhrase('doc_text_kept'));
  });

  it('[web-api:agent-doc-lifecycle] the doc action card: the contract becomes the card model, and the answer carries its actions', () => {
    const card: ChatDocActionItem = { actionId: ACTION_ID, docId: DOC, ref: 'DOC-4', title: 'October minutes', action: 'archive', state: 'applied', docState: 'archived' };
    expect(chatDocActionOf(ACTION)).toEqual(card);
    const answer = chatMessageOf({ id: MESSAGE, role: 'assistant', status: 'done', markdown: 'Iarchived.', createdAt: AT, feedback: null, docActions: [ACTION] }, { workspaceId: WS });
    expect(answer.docActions).toEqual([card]);
    expect(chatMessageOf({ id: MESSAGE, role: 'assistant', status: 'done', markdown: 'Nothing.', createdAt: AT, feedback: null }, { workspaceId: WS })).not.toHaveProperty('docActions');
  });

  it('[web-api:agent-doc-lifecycle] the undo in the conversation sends a POST with no body and an Idempotency-Key and returns the undone card', async () => {
    const { api, calls } = recordingClient(json(200, { action: { ...ACTION, state: 'undone', docState: 'active' } }));
    expect(await undoDocAction(api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ actionId: ACTION_ID, state: 'undone', docState: 'active' });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${MESSAGE}/doc-actions/${ACTION_ID}/undo`, body: undefined, key: 'key-1' },
    ]);
    const ok = recordingClient(json(200, { action: { ...ACTION, state: 'undone', docState: 'active' } }));
    expect(await undoDocActionOutcome(ok.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: true, action: { state: 'undone' } });
  });

  it('[web-api:agent-doc-lifecycle] the undo failures: the doc changed after the action (422 edit_changed_after), the action that is gone (404) and the rest, each with the card sentence', async () => {
    const changed = recordingClient(json(422, errorBody('validation', { issues: [{ path: ['actionId'], code: 'edit_changed_after' }] })));
    expect(await undoDocActionOutcome(changed.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: false, reason: 'changed-after' });
    const missing = recordingClient(json(404, errorBody('not_found', { resource: 'chat_message' })));
    expect(await undoDocActionOutcome(missing.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: false, reason: 'not-found' });
    expect(undoDocActionFailureText({ reason: 'changed-after' })).toBe("The doc changed after this action. Nothing was undone, so that change isn't lost.");
    expect(undoDocActionFailureText({ reason: 'not-found' })).toBe('This action no longer exists.');
    expect(undoDocActionFailureText({ reason: 'failed', traceId: TRACE })).toBe("Couldn't undo right now. Try again.");
  });

  it('[web-api:agent-doc-lifecycle] the undone card replaces the one of its answer on any page, and the re-read covers the conversation, Archived and the Trash', () => {
    const card = chatDocActionOf(ACTION);
    const answer: ChatMessageData = { id: 'm-4', role: 'assistant', markdown: 'Iarchived.', createdAt: AT, status: 'done', feedback: null, docActions: [card, { ...card, actionId: 'another' }] };
    const plain: ChatMessageData = { id: 'm-6', role: 'assistant', markdown: 'Oi.', createdAt: AT, status: 'done', feedback: null };
    const data: ConversationPages = {
      pages: [{ conversation: { id: CONVERSATION, title: 'Docs', messages: [answer, plain] }, selection: null, earlierCursor: null, failures: {} }],
      pageParams: [null],
    };
    const undone = readOfPages(withPageDocAction(data, 'm-4', { ...card, state: 'undone', docState: 'active' }));
    expect(undone?.conversation.messages[0]?.docActions?.map((item) => item.state)).toEqual(['undone', 'applied']);
    expect(readOfPages(withPageDocAction(data, 'm-6', card))?.conversation.messages[1]).not.toHaveProperty('docActions');
    expect(withPageDocAction(undefined, 'm-4', card)).toBeUndefined();

    expect(keysAfterChatDocAction(WS, CONVERSATION)).toEqual([queryKeys.chatConversation(WS, CONVERSATION), ...keysAffectedByDocLeave(WS)]);
    const afterAnswer = keysAfterChatAnswer(WS, CONVERSATION, true).map((key) => JSON.stringify(key));
    expect(new Set(afterAnswer).size).toBe(afterAnswer.length);
    for (const key of keysAffectedByDocLeave(WS)) expect(afterAnswer).toContain(JSON.stringify(key));
  });
});
