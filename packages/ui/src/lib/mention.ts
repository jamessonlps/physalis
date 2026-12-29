import { m } from '@physalis/i18n';

import type { MentionOption } from '#lib/model/references';

export const MENTION_QUERY_MAX = 60;

export interface MentionTrigger {
  start: number;
  query: string;
}

export function mentionTrigger(text: string, caret: number): MentionTrigger | null {
  for (let index = caret - 1; index >= 0; index -= 1) {
    const char = text.charAt(index);
    if (char === '\n' || char === '\r') return null;
    if (char !== '@') continue;
    const before = index === 0 ? '' : text.charAt(index - 1);
    if (before !== '' && !/\s/.test(before)) continue;
    const query = text.slice(index + 1, caret);
    return query.length > MENTION_QUERY_MAX ? null : { start: index, query };
  }
  return null;
}

export function applyMention(text: string, trigger: MentionTrigger, caret: number, ref: string): { text: string; caret: number } {
  const inserted = `${ref} `;
  return { text: `${text.slice(0, trigger.start)}${inserted}${text.slice(caret)}`, caret: trigger.start + inserted.length };
}

export function moveActive(active: number, step: 1 | -1, length: number): number {
  if (length === 0) return 0;
  return (active + step + length) % length;
}

export function orderedMentionOptions(options: readonly MentionOption[]): MentionOption[] {
  return [...options.filter((option) => option.kind === 'doc'), ...options.filter((option) => option.kind === 'task')];
}

export const MENTION_HINT = m.docs.mentionHint;
export const MENTION_DOCS_LABEL = m.docs.docsGroup;
export const MENTION_TASKS_LABEL = m.docs.tasksGroup;
export const MENTION_LOADING_TEXT = m.docs.searching;
export const MENTION_EMPTY_TEXT = m.docs.mentionEmpty;
export const MENTION_ERROR_TEXT = m.docs.searchError;
export const MENTION_RETRY_LABEL = m.common.tryAgain;
