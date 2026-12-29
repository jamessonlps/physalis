import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = (value: number) =>
  new Proxy({}, { get: (_target, key) => (key === 'count' || key === 'done' || key === 'total' ? value : 'x') });

describe('[i18n:chat-en] the messages of chat and golden set', () => {
  it.each(LOCALE_IDS)('[i18n:chat-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = [...Object.entries(catalog.chat), ...Object.entries(catalog.goldenSet)];

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });

  it('[i18n:chat-en] counts in English with 0, 1 and 2', async () => {
    const { chat, goldenSet } = await loadCatalog(LOCALES.en, LOCALES.en);
    for (const [count, sources, tasks, pending, created] of [
      [0, '0 sources', 'Created 0 tasks in Backend', '0 answers to review', '0 subtasks created'],
      [1, '1 source', 'Created 1 task in Backend', '1 answer to review', 'Subtask created'],
      [2, '2 sources', 'Created 2 tasks in Backend', '2 answers to review', '2 subtasks created'],
    ] as const) {
      expect(chat.sourceCount({ count })).toBe(sources);
      expect(chat.createdCountIn({ count, list: 'Backend' })).toBe(tasks);
      expect(goldenSet.pendingCount({ count })).toBe(pending);
      expect(chat.subtasksCreated({ count })).toBe(created);
    }
    expect(chat.someSubtasksCreated({ done: 1, total: 3 })).toBe('1 of 3 subtasks was created');
    expect(chat.someSubtasksCreated({ done: 2, total: 3 })).toBe('2 of 3 subtasks were created');
  });

  it('[i18n:chat-en] the pt-BR counts keep zero in the plural', async () => {
    const { chat, goldenSet } = await loadCatalog(LOCALES['pt-BR'], LOCALES.en);
    expect(chat.sourceCount({ count: 0 })).toBe('0 fontes');
    expect(chat.createdCount({ count: 0 })).toBe('Criei 0 tarefas');
    expect(chat.subtasksCreated({ count: 0 })).toBe('0 subtarefas criadas');
    expect(goldenSet.unsupportedClaims({ count: 1 })).toBe('1 afirmação sem fonte');
  });
});
