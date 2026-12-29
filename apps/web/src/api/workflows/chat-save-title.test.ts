import { it, expect, describe } from 'vitest';
import type { ChatMessageData } from '@physalis/ui';

import { questionBefore } from './chat-save-title';

const CODE_ONLY = '```ts\nconst total = 1;\n```';

function message(id: string, role: ChatMessageData['role'], markdown: string): ChatMessageData {
  return { id, role, markdown, createdAt: '2026-11-19T12:00:00.000Z' };
}

describe('[web-api:chat-title-code-only] the title suggested when saving the answer', () => {

  it('[web-api:chat-title-code-only] the answer’s question is the nearest earlier person message; without it, empty', () => {
    const messages = [
      message('p1', 'user', 'First question'),
      message('r1', 'assistant', 'First answer'),
      message('p2', 'user', 'Second question'),
      message('r2', 'assistant', CODE_ONLY),
      message('r3', 'assistant', 'Repeated answer'),
    ];
    expect(questionBefore(messages, 'r1')).toBe('First question');
    expect(questionBefore(messages, 'r2')).toBe('Second question');
    expect(questionBefore(messages, 'r3')).toBe('Second question');
    expect(questionBefore(messages, 'p1')).toBe('');
    expect(questionBefore(messages, 'another')).toBe('');
    expect(questionBefore([message('r0', 'assistant', 'No question before')], 'r0')).toBe('');
  });
});
