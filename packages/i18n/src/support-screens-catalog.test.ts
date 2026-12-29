import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = (count: number) => new Proxy({}, { get: (_target, key) => (key === 'count' ? count : 'x') });

describe('[i18n:support-screens-en] the messages of search, notifications, trash, approvals and imports', () => {
  it.each(LOCALE_IDS)('[i18n:support-screens-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = [
      ...Object.entries(catalog.search),
      ...Object.entries(catalog.notifications),
      ...Object.entries(catalog.trash),
      ...Object.entries(catalog.approvals),
      ...Object.entries(catalog.imports),
    ];

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });

  it.each(LOCALE_IDS)('[i18n:support-screens-en] the sentences that change with a value read both ways in %s', async (locale) => {
    const { approvals, imports, trash, search } = await loadCatalog(LOCALES[locale], LOCALES.en);

    expect(approvals.proposed({ when: 'now', left: null })).not.toContain('left');
    expect(approvals.proposed({ when: 'now', left: '2 h' })).toContain('2 h');
    expect(approvals.appliedText({ who: 'Ana', when: null, outcome: 'Done.' })).toContain('Done.');
    expect(approvals.appliedText({ who: 'Ana', when: 'Dec 10, 2026', outcome: 'Done.' })).toContain('Dec 10, 2026');
    expect(approvals.rejectedText({ who: 'Ana', when: null })).toContain('Ana');
    expect(approvals.rejectedText({ who: 'Ana', when: 'Dec 10, 2026' })).toContain('Dec 10, 2026');
    expect(approvals.appliedOutcome({ operations: 1, tasks: 1, spawned: 0 })).not.toMatch(/\d+ (next|próxim)/);
    expect(approvals.appliedOutcome({ operations: 1, tasks: 1, spawned: 2 })).toMatch(/2 /);
    expect(approvals.conflictOutcome({ refs: 'TASK-1', changedTasks: 1, operations: 1 })).toContain('TASK-1');
    expect(approvals.conflictOutcome({ refs: 'TASK-1 and TASK-2', changedTasks: 2, operations: 3 })).toContain('TASK-1 and TASK-2');
    expect(imports.noteLocation({ kind: 'task', location: 'Work' })).toContain('Work');
    expect(imports.noteLocation({ kind: 'doc', location: 'Work' })).toContain('Work');
    expect(trash.restoredTo({ location: 'Work', subtasks: 0 })).not.toMatch(/\d/);
    expect(trash.restoredTo({ location: 'Work', subtasks: 2 })).toMatch(/2/);
    expect(search.resultsFor({ count: 2, showing: false })).not.toMatch(/Mostrando|Showing/);
  });

  it('[i18n:support-screens-en] counts say the number and the noun in each language, zero included', async () => {
    const en = (await loadCatalog(LOCALES.en, LOCALES.en)).approvals;
    const pt = (await loadCatalog(LOCALES['pt-BR'], LOCALES.en)).approvals;

    expect(en.operationsCount({ count: 0 })).toBe('0 operations');
    expect(en.operationsCount({ count: 1 })).toBe('1 operation');
    expect(pt.operationsCount({ count: 0 })).toBe('0 operações');
    expect(pt.operationsCount({ count: 1 })).toBe('1 operação');
    expect(pt.operationsCount({ count: 2 })).toBe('2 operações');
  });
});
