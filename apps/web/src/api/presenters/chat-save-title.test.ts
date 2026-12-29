import { it, expect, describe } from 'vitest';
import { chatTitleFrom } from '@physalis/ui';

import { saveTitleFor, SAVED_ANSWER_TITLE } from './chat-save-title';

const CODE_ONLY = '```ts\nconst total = 1;\n```';
const DEFAULT_TITLE = chatTitleFrom('');

describe('[web-api:chat-title-code-only] the title suggested when saving the answer', () => {
  it('[web-api:chat-title-code-only] an answer with prose gives its own title, without looking at the question', () => {
    expect(saveTitleFor('## Deadlines for the week\n\nThree tasks are due.', 'Which tasks are due?')).toBe('Deadlines for the week');
    expect(saveTitleFor('Three tasks are due this week.\n\n```\ncode\n```', CODE_ONLY)).toBe('Three tasks are due this week.');
  });

  it('[web-api:chat-title-code-only] an answer with only code uses the question', () => {
    expect(saveTitleFor(CODE_ONLY, 'How do I add up the deadlines?')).toBe('How do I add up the deadlines?');
    expect(saveTitleFor('', '**Summary** of the project\n\nwith details')).toBe('Summary of the project');
  });

  it('[web-api:chat-title-code-only] only code and a question without prose (empty, only code or no question) give "Chat answer"', () => {
    expect(SAVED_ANSWER_TITLE).toBe('Chat answer');
    expect(saveTitleFor(CODE_ONLY, '')).toBe('Chat answer');
    expect(saveTitleFor(CODE_ONLY, '```\nonly code\n```')).toBe('Chat answer');
    expect(saveTitleFor('', '   \n ')).toBe('Chat answer');
  });

  it('[web-api:chat-title-code-only] never returns the conversation’s default title', () => {
    const answers = ['', '   ', CODE_ONLY, '```\n```', 'Normal text'];
    const questions = ['', CODE_ONLY, 'Normal question'];
    for (const answer of answers) {
      for (const question of questions) expect(saveTitleFor(answer, question)).not.toBe(DEFAULT_TITLE);
    }
    expect(DEFAULT_TITLE).toBe('New conversation');
  });
});
