import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as chatStore from './chat-store';
import { buildChatActions } from './chat';
import { resetState } from './engine/store';

const CONVERSATION = 'c-organize';

function seededAnswer() {
  const answer = chatStore
    .getChatState()
    .conversations.find((item) => item.id === CONVERSATION)
    ?.messages.find((item) => item.role === 'assistant');
  const [applied, failed] = answer?.docEdits ?? [];
  if (answer === undefined || applied === undefined || failed === undefined) throw new Error('the seed carries two doc edit cards');
  return { answer, applied, failed };
}

const cardsNow = (messageId: string) =>
  chatStore
    .getChatState()
    .conversations.find((item) => item.id === CONVERSATION)
    ?.messages.find((item) => item.id === messageId)?.docEdits;

describe('[web:brain-revert-mock] the Brain doc edit cards, in simulated mode', () => {
  beforeEach(() => {
    vi.stubGlobal('window', globalThis);
    vi.useFakeTimers();
    resetState();
    chatStore.resetChat();
  });

  afterEach(() => {
    chatStore.resetChat();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('[web:brain-revert-mock] the seed brings an edit in the doc and one that did not get in, both with no undo', () => {
    const { applied, failed } = seededAnswer();
    expect(applied).toMatchObject({ ref: 'doc-meeting', docState: 'active', edit: { status: 'applied' }, undo: null });
    expect(failed).toMatchObject({ ref: 'doc-search', docState: 'active', edit: { status: 'failed', code: 'text_not_found' }, undo: null });
  });

  it('[web:brain-revert-mock] the simulated undo takes the applied edit to undone, with one passage back; repeating changes nothing', async () => {
    const actions = buildChatActions();
    const { answer, applied, failed } = seededAnswer();
    expect(await actions.undoDocEdit(CONVERSATION, answer.id, applied.editId)).toEqual({ ok: true, notice: null });
    expect(cardsNow(answer.id)).toEqual([{ ...applied, undo: { status: 'applied', restored: 1, kept: 0 } }, failed]);
    expect(await actions.undoDocEdit(CONVERSATION, answer.id, applied.editId)).toEqual({ ok: true, notice: null });
    expect(cardsNow(answer.id)?.[0]?.undo).toEqual({ status: 'applied', restored: 1, kept: 0 });
  });

  it('[web:brain-revert-mock] a card that does not exist, of another answer, or whose edit did not get in is not-found', async () => {
    const actions = buildChatActions();
    const { answer, applied, failed } = seededAnswer();
    expect(await actions.undoDocEdit(CONVERSATION, answer.id, 'another')).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.undoDocEdit(CONVERSATION, 'other-message', applied.editId)).toEqual({ ok: false, reason: 'not-found' });
    expect(await actions.undoDocEdit(CONVERSATION, answer.id, failed.editId)).toEqual({ ok: false, reason: 'not-found' });
    expect(cardsNow(answer.id)).toEqual([applied, failed]);
  });
});
