import { it, expect, describe } from 'vitest';
import { ChatStructureAction } from '@physalis/contracts';
import type { ChatMessageData, ChatStructureActionItem } from '@physalis/ui';

import { createApiClient } from '../core/client';
import { chatMessageOf, chatStructureActionOf } from '../mappers/chat';
import { undoStructureActionFailureText } from '../presenters/chat-edits';
import { keysAfterChatAnswer } from '../query-keys/chat-conversation';
import { keysAfterChatStructureAction } from '../query-keys/chat-edits';
import { queryKeys } from '../query-keys/index';
import { keysAffectedByContainerMove } from '../query-keys/structure-move';
import { keysAffectedByDocLeave } from '../query-keys/trash';
import { readOfPages, withPageStructureAction, type ConversationPages } from './chat-pages';
import { undoStructureAction, undoStructureActionOutcome } from './chat-structure-actions';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CONVERSATION = '019a0000-0000-7000-8000-000000000c01';
const MESSAGE = '019a0000-0000-7000-8000-000000000c03';
const ACTION_ID = '019a0000-0000-7000-8000-000000000e01';
const LIST = '019a0000-0000-7000-8000-000000000e02';
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const AT = '2026-11-30T12:00:00.000Z';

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

const ACTION = ChatStructureAction.parse({
  actionId: ACTION_ID,
  action: 'move_list',
  nodeKind: 'list',
  nodeId: LIST,
  ref: null,
  name: 'Shopping',
  from: ['Home'],
  to: ['Home', 'Construction'],
  reordered: false,
  state: 'applied',
  nodeState: 'active',
});

describe('[web-api:brain-structure-client] the structure action card of the Brain', () => {
  it('[web-api:brain-structure-client] the contract becomes the card model, and the answer carries its actions', () => {
    const card: ChatStructureActionItem = {
      actionId: ACTION_ID,
      action: 'move_list',
      nodeKind: 'list',
      nodeId: LIST,
      ref: null,
      name: 'Shopping',
      from: ['Home'],
      to: ['Home', 'Construction'],
      reordered: false,
      state: 'applied',
      nodeState: 'active',
    };
    expect(chatStructureActionOf(ACTION)).toEqual(card);
    expect(chatStructureActionOf({ ...ACTION, action: 'reorder_space', nodeKind: 'space', from: null, to: null, reordered: true })).toMatchObject({ from: null, to: null, reordered: true });
    const answer = chatMessageOf({ id: MESSAGE, role: 'assistant', status: 'done', markdown: 'I moved it.', createdAt: AT, feedback: null, structureActions: [ACTION] }, { workspaceId: WS });
    expect(answer.structureActions).toEqual([card]);
    expect(chatMessageOf({ id: MESSAGE, role: 'assistant', status: 'done', markdown: 'Nothing.', createdAt: AT, feedback: null }, { workspaceId: WS })).not.toHaveProperty('structureActions');
  });

  it('[web-api:brain-structure-client] the undo sends a POST with no body and an Idempotency-Key and returns the undone card', async () => {
    const undone = { action: { ...ACTION, state: 'undone' } };
    const { api, calls } = recordingClient(json(200, undone));
    expect(await undoStructureAction(api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ actionId: ACTION_ID, state: 'undone', nodeState: 'active' });
    expect(calls).toEqual([
      { method: 'POST', url: `/api/workspaces/${WS}/chat/conversations/${CONVERSATION}/messages/${MESSAGE}/structure-actions/${ACTION_ID}/undo`, body: undefined, key: 'key-1' },
    ]);
    const ok = recordingClient(json(200, undone));
    expect(await undoStructureActionOutcome(ok.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: true, action: { state: 'undone' } });
  });

  it('[web-api:brain-structure-client] the undo failures: something changed after the action (422 edit_changed_after), the action that is gone (404) and the rest, each with the card sentence', async () => {
    const changed = recordingClient(json(422, errorBody('validation', { issues: [{ path: ['actionId'], code: 'edit_changed_after' }] })));
    expect(await undoStructureActionOutcome(changed.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: false, reason: 'changed-after' });
    const missing = recordingClient(json(404, errorBody('not_found', { resource: 'chat_message' })));
    expect(await undoStructureActionOutcome(missing.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: false, reason: 'not-found' });
    const broken = recordingClient(json(500, errorBody('internal', null)));
    expect(await undoStructureActionOutcome(broken.api, WS, CONVERSATION, MESSAGE, ACTION_ID)).toMatchObject({ ok: false, reason: 'failed' });
    expect(undoStructureActionFailureText({ reason: 'changed-after' })).toBe("This changed after the action. Nothing was undone, so that change isn't lost.");
    expect(undoStructureActionFailureText({ reason: 'not-found' })).toBe('This action no longer exists.');
    expect(undoStructureActionFailureText({ reason: 'failed', traceId: TRACE })).toBe("Couldn't undo right now. Try again.");
  });

  it('[web-api:brain-structure-client] the undone card replaces the one of its answer on any page, and the re-read covers the conversation, the hierarchy and the docs', () => {
    const card = chatStructureActionOf(ACTION);
    const answer: ChatMessageData = { id: 'm-4', role: 'assistant', markdown: 'I moved it.', createdAt: AT, status: 'done', feedback: null, structureActions: [card, { ...card, actionId: 'another' }] };
    const plain: ChatMessageData = { id: 'm-6', role: 'assistant', markdown: 'Oi.', createdAt: AT, status: 'done', feedback: null };
    const data: ConversationPages = {
      pages: [{ conversation: { id: CONVERSATION, title: 'Structure', messages: [answer, plain] }, selection: null, earlierCursor: null, failures: {} }],
      pageParams: [null],
    };
    const undone = readOfPages(withPageStructureAction(data, 'm-4', { ...card, state: 'undone' }));
    expect(undone?.conversation.messages[0]?.structureActions?.map((item) => item.state)).toEqual(['undone', 'applied']);
    expect(readOfPages(withPageStructureAction(data, 'm-6', card))?.conversation.messages[1]).not.toHaveProperty('structureActions');
    expect(withPageStructureAction(undefined, 'm-4', card)).toBeUndefined();

    const keys = keysAfterChatStructureAction(WS, CONVERSATION).map((key) => JSON.stringify(key));
    expect(keys[0]).toBe(JSON.stringify(queryKeys.chatConversation(WS, CONVERSATION)));
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of [...keysAffectedByContainerMove(WS), ...keysAffectedByDocLeave(WS)]) expect(keys).toContain(JSON.stringify(key));
    const afterAnswer = keysAfterChatAnswer(WS, CONVERSATION, true).map((key) => JSON.stringify(key));
    for (const key of keysAffectedByContainerMove(WS)) expect(afterAnswer).toContain(JSON.stringify(key));
  });
});
