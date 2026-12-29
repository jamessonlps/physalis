import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = (count: number) => new Proxy({}, { get: (_target, key) => (key === 'count' || key === 'max' || key === 'seconds' ? count : 'x') });

describe('[i18n:shell-en] the messages of the shell and common areas', () => {
  it.each(LOCALE_IDS)('[i18n:shell-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = [...Object.entries(catalog.shell), ...Object.entries(catalog.common)];

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });

  it('[i18n:shell-en] the plural of the open tasks that block, in both languages', async () => {
    const english = (await loadCatalog(LOCALES.en, LOCALES.en)).shell;
    const portuguese = (await loadCatalog(LOCALES['pt-BR'], LOCALES.en)).shell;

    expect([0, 1, 2].map((count) => english.blockedBy({ count }))).toEqual(['Blocked by 0 open tasks', 'Blocked by 1 open task', 'Blocked by 2 open tasks']);
    expect([0, 1, 2].map((count) => portuguese.blockedBy({ count }))).toEqual([
      'Bloqueada por 0 tarefas abertas',
      'Bloqueada por 1 tarefa aberta',
      'Bloqueada por 2 tarefas abertas',
    ]);
    expect([0, 1, 2].map((count) => english.blockedChip({ count }))).toEqual([
      'Blocked<rest> by 0 open tasks</rest>',
      'Blocked<rest> by 1 open task</rest>',
      'Blocked<rest> by 2 open tasks</rest>',
    ]);
  });

  it('[i18n:shell-en] sentences whose structure changes in English', async () => {
    const { shell, common } = await loadCatalog(LOCALES.en, LOCALES.en);

    expect(shell.moveDocTitle({ name: 'Notes' })).toBe('Move doc Notes');
    expect(shell.newListIn({ parent: 'Home' })).toBe('New list in Home');
    expect(shell.createTaskHint({ list: 'Backend' })).toBe('in Backend');
    expect(shell.waitingForYou({ count: 1 })).toBe('1 waiting for you');
    expect(common.andMore({ first: 'Backend', count: 2 })).toBe('Backend and 2 more');
  });
});
