import { CHAT_FEEDBACK_REASONS, ChatParts } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  canRetry,
  chatPreviewOf,
  chatTitleFrom,
  conversationIsLocalOnly,
  formatChatRef,
  goldenCauseOf,
  historyOf,
  isDefaultChatTitle,
  leftoverAnswers,
  messageOutputOf,
  normalizeRating,
  normalizeRenameConversation,
  sameQuestion,
  type StoredChatMessage,
} from './chat.ts';
import { decodeCursor, encodeCursor } from '../../../shared/domain/index.ts';
import { ChatConversationCursorKey, ChatMessageCursorKey } from './cursor.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const ID = '019a0000-0000-7000-8000-000000001100';
const OTHER = '019a0000-0000-7000-8000-000000001101';
const AT = new Date('2026-11-19T12:00:00.000Z');

function message(overrides: Partial<StoredChatMessage> & Pick<StoredChatMessage, 'role'>): StoredChatMessage {
  return { id: ID, seq: 1, status: overrides.role === 'user' ? null : 'done', parts: [], createdAt: AT, provider: null, model: null, errorCode: null, ...overrides };
}

const text = (value: string) => [{ type: 'text', text: value }];

function failureOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

describe('[core:chat-rules] pure rules of the chat', () => {
  it('[core:chat-rules] the title comes from the first line of the first question, with 48 characters and a cut at a word', () => {
    expect(chatTitleFrom('  What is due   this week?\nAnd then?', 'pt-BR')).toBe('What is due this week?');
    expect(chatTitleFrom('   \n  ', 'pt-BR')).toBe('Nova conversa');
    expect(chatTitleFrom('   \n  ', 'en')).toBe('New conversation');
    expect(isDefaultChatTitle('Nova conversa')).toBe(true);
    expect(isDefaultChatTitle('New conversation')).toBe(true);
    expect(isDefaultChatTitle('Another title')).toBe(false);
    const long = 'Which launch tasks are overdue and have no assignee set';
    expect(chatTitleFrom(long, 'pt-BR')).toBe('Which launch tasks are overdue and have no…');
    expect(chatTitleFrom('a'.repeat(60), 'pt-BR')).toBe(`${'a'.repeat(48)}…`);
    expect(chatTitleFrom('aaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'pt-BR')).toBe('aaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb…');
    expect(formatChatRef(7)).toBe('CHAT-7');
  });

  it('[core:chat-rules] the preview strips code and markup and cuts at 90 characters', () => {
    expect(chatPreviewOf('**Summary** of the `week`:\n```ts\nconst x = 1;\n```\n> see [1]')).toBe('Summary of the week: see 1');
    expect(chatPreviewOf('x'.repeat(200))).toHaveLength(90);
  });

  it('[core:chat-rules] each reason has its cause in the golden set', () => {
    expect(CHAT_FEEDBACK_REASONS.map((reason) => goldenCauseOf(reason))).toEqual(['search', 'ranking', 'context', 'reasoning', 'outdated', 'other']);
    expect(goldenCauseOf(null)).toBe('other');
  });

  it('[core:chat-rules] retries only with the question without an answer, or when the last answer failed', () => {
    expect(canRetry([])).toBe(false);
    expect(canRetry([message({ role: 'user' })])).toBe(true);
    expect(canRetry([message({ role: 'user' }), message({ role: 'assistant', status: 'failed' })])).toBe(true);
    expect(canRetry([message({ role: 'user' }), message({ role: 'assistant', status: 'done' })])).toBe(false);
    expect(canRetry([message({ role: 'user' }), message({ role: 'assistant', status: 'stopped' })])).toBe(false);
  });

  it('[core:chat-rules] the leftover streaming response is the one that closes as interrupted', () => {
    const rows = [message({ role: 'user', id: 'a' }), message({ role: 'assistant', id: 'b', status: 'streaming' }), message({ role: 'assistant', id: 'c', status: 'done' })];
    expect(leftoverAnswers(rows)).toEqual(['b']);
    expect(leftoverAnswers([])).toEqual([]);
  });

  it('[core:chat-rules] the history carries only the text, without the failures, from the newest backwards up to the cap', () => {
    const rows = [
      message({ role: 'user', parts: text('first') }),
      message({ role: 'assistant', parts: text('answer one') }),
      message({ role: 'user', parts: text('second') }),
      message({ role: 'assistant', status: 'failed', errorCode: 'timeout', parts: text('partial') }),
      message({ role: 'assistant', status: 'stopped', parts: [] }),
      message({ role: 'user', parts: [...text('third'), { type: 'privacy', localOnly: true }] }),
      message({ role: 'assistant', status: 'streaming', parts: text('running') }),
    ];
    expect(historyOf(rows, 1000)).toEqual([
      { role: 'user', text: 'first' },
      { role: 'assistant', text: 'answer one' },
      { role: 'user', text: 'second' },
      { role: 'user', text: 'third' },
    ]);
    expect(historyOf(rows, 'third'.length + 'second'.length)).toEqual([
      { role: 'user', text: 'second' },
      { role: 'user', text: 'third' },
    ]);
    expect(conversationIsLocalOnly(rows)).toBe(true);
    expect(conversationIsLocalOnly(rows.slice(0, 2))).toBe(false);
  });

  it('[core:chat-rules] the same question is the same text and the same context, in order', () => {
    const parts = ChatParts.parse([...text('Question'), { type: 'context', items: [{ kind: 'task', id: ID, label: 'Task', hint: 'TASK-1' }] }]);
    expect(sameQuestion(parts, 'Question', [{ kind: 'task', id: ID }])).toBe(true);
    expect(sameQuestion(parts, 'Other', [{ kind: 'task', id: ID }])).toBe(false);
    expect(sameQuestion(parts, 'Question', [{ kind: 'doc', id: ID }])).toBe(false);
    expect(sameQuestion(parts, 'Question', [])).toBe(false);
  });

  it('[core:chat-rules] reading the parts builds the question and the answer as the screen reads them', () => {
    const question = messageOutputOf(message({ role: 'user', parts: [...text('Oi'), { type: 'context', items: [] }] }), null);
    expect(question).toEqual({ id: ID, role: 'user', status: null, markdown: 'Oi', createdAt: AT.toISOString(), context: [], feedback: null });
    const call = { id: 'c1', kind: 'search', label: 'Searched tasks and docs for "x"', status: 'done', resultCount: 1 };
    const answer = messageOutputOf(
      message({
        role: 'assistant',
        status: 'failed',
        errorCode: 'timeout',
        provider: 'fake',
        model: 'fake-chat',
        parts: [...text('Part '), { type: 'tool_call', call }, ...text('final'), { type: 'claims', unsupported: 2 }, { type: 'claims', unsupported: 1 }],
      }),
      { rating: 'down', reason: 'other', note: null },
    );
    expect(answer).toEqual({
      id: ID,
      role: 'assistant',
      status: 'failed',
      markdown: 'Part final',
      createdAt: AT.toISOString(),
      toolCalls: [call],
      citations: [],
      tasks: [],
      unsupportedClaims: 3,
      provider: 'fake',
      model: 'fake-chat',
      feedback: { rating: 'down', reason: 'other', note: null },
      errorCode: 'timeout',
    });
    expect(() => messageOutputOf(message({ role: 'user', parts: [{ type: 'image' }] }), null)).toThrow();
    const citation = { n: 1, kind: 'task', ref: 'TASK-1', title: 'Task', revision: 2, excerpt: 'passage', where: null, fileId: null };
    const card = { ref: 'TASK-1', title: 'Task', statusName: 'To do', statusGroup: 'not_started', priority: null, assigneeName: null, dueDate: null };
    const streaming = messageOutputOf(message({ role: 'assistant', status: 'streaming', parts: [{ type: 'citations', items: [citation] }, { type: 'tasks', items: [card] }] }), null);
    expect(streaming).toEqual({ id: ID, role: 'assistant', status: 'streaming', markdown: '', createdAt: AT.toISOString(), toolCalls: [], citations: [citation], tasks: [card], unsupportedClaims: 0, feedback: null });
  });

  it('[core:chat-rules] the requests are normalized and the invalid ones are validation', () => {
    expect(normalizeRenameConversation(ID, { title: 'New' })).toEqual({ conversationId: ID, title: 'New' });
    expect(failureOf(() => normalizeRenameConversation('x', { title: 'New' }))).toEqual({ kind: 'validation', issues: [{ path: ['conversationId'], code: 'invalid_format' }] });
    expect(normalizeRating(ID, OTHER, { rating: 'down', reason: 'outdated', note: 'old' })).toEqual({ conversationId: ID, messageId: OTHER, rating: 'down', reason: 'outdated', note: 'old' });
    expect(normalizeRating(ID, OTHER, { rating: 'up' })).toEqual({ conversationId: ID, messageId: OTHER, rating: 'up', reason: null, note: null });
    expect(failureOf(() => normalizeRating(ID, 'y', { rating: 'up' }))).toMatchObject({ kind: 'validation', issues: [{ path: ['messageId'] }] });
    expect(failureOf(() => normalizeRating(ID, OTHER, { rating: 'up', reason: 'other' }))).toMatchObject({ kind: 'validation' });
  });
});

describe('[core:chat-rules] chat cursors', () => {
  it('[core:chat-rules] the history cursor and the messages cursor go back and forth, tied to the query', () => {
    const page = encodeCursor('chat:conversations', { t: '2026-11-19T12:00:00.123456Z', id: ID });
    expect(decodeCursor(page, 'chat:conversations', ChatConversationCursorKey)).toEqual({ t: '2026-11-19T12:00:00.123456Z', id: ID });
    const earlier = encodeCursor(`chat:${ID}`, { s: 7 });
    expect(decodeCursor(earlier, `chat:${ID}`, ChatMessageCursorKey)).toEqual({ s: 7 });
    expect(() => decodeCursor(earlier, `chat:${OTHER}`, ChatMessageCursorKey)).toThrow(DomainFailure);
  });
});
