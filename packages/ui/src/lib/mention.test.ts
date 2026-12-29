import { describe, expect, it } from 'vitest';

import type { MentionOption } from '#lib/model/references';

import { applyMention, MENTION_QUERY_MAX, mentionTrigger, moveActive, orderedMentionOptions } from './mention';

describe('[ui:markdown-mention-picker] mentionTrigger', () => {
  it('opens at the start of the text', () => {
    expect(mentionTrigger('@bus', 4)).toEqual({ start: 0, query: 'bus' });
  });

  it('opens after a space and after a line break', () => {
    expect(mentionTrigger('find @plan', 11)).toEqual({ start: 5, query: 'plan' });
    expect(mentionTrigger('lines\n@plan', 12)).toEqual({ start: 6, query: 'plan' });
  });

  it('does not open inside an address like a@b.com', () => {
    expect(mentionTrigger('write a@b.com', 15)).toBeNull();
    expect(mentionTrigger('a@b', 3)).toBeNull();
  });

  it('keeps the spaces of a title in the search', () => {
    expect(mentionTrigger('see @Hybrid search', 18)).toEqual({ start: 4, query: 'Hybrid search' });
  });

  it('does not cross a line break back to an earlier @', () => {
    expect(mentionTrigger('@plan\nanother line', 18)).toBeNull();
  });

  it('closes when the search passes the limit of 60 characters', () => {
    const at = (size: number) => `@${'a'.repeat(size)}`;
    expect(mentionTrigger(at(MENTION_QUERY_MAX), MENTION_QUERY_MAX + 1)).toEqual({ start: 0, query: 'a'.repeat(MENTION_QUERY_MAX) });
    expect(mentionTrigger(at(MENTION_QUERY_MAX + 1), MENTION_QUERY_MAX + 2)).toBeNull();
  });

  it('reads only up to the cursor, with the cursor in the middle of the text', () => {
    expect(mentionTrigger('see @plan after', 9)).toEqual({ start: 4, query: 'plan' });
    expect(mentionTrigger('see @plan after', 3)).toBeNull();
  });

  it('opens with an empty search right after the @', () => {
    expect(mentionTrigger('ver @', 5)).toEqual({ start: 4, query: '' });
  });
});

describe('[ui:markdown-mention-picker] applyMention', () => {
  it('replaces @search with the ref and a space, and puts the cursor right after the space', () => {
    const text = 'see @pla after';
    const trigger = mentionTrigger(text, 8);
    expect(trigger).not.toBeNull();
    if (trigger === null) return;
    expect(applyMention(text, trigger, 8, 'DOC-12')).toEqual({ text: 'see DOC-12  after', caret: 11 });
  });

  it('works at the end of the text', () => {
    const trigger = { start: 0, query: 'x' };
    expect(applyMention('@x', trigger, 2, 'TASK-7')).toEqual({ text: 'TASK-7 ', caret: 7 });
  });
});

describe('[ui:markdown-mention-picker] navigation', () => {
  it('goes around at both ends', () => {
    expect(moveActive(0, 1, 3)).toBe(1);
    expect(moveActive(2, 1, 3)).toBe(0);
    expect(moveActive(0, -1, 3)).toBe(2);
    expect(moveActive(1, -1, 3)).toBe(0);
  });

  it('stays at zero with no options', () => {
    expect(moveActive(0, 1, 0)).toBe(0);
    expect(moveActive(0, -1, 0)).toBe(0);
  });

  it('orders the docs before the tasks, each in the order they came', () => {
    const options: MentionOption[] = [
      { kind: 'task', ref: 'TASK-2', title: 'b' },
      { kind: 'doc', ref: 'DOC-9', title: 'c' },
      { kind: 'task', ref: 'TASK-1', title: 'a' },
      { kind: 'doc', ref: 'DOC-3', title: 'd' },
    ];
    expect(orderedMentionOptions(options).map((option) => option.ref)).toEqual(['DOC-9', 'DOC-3', 'TASK-2', 'TASK-1']);
  });
});
