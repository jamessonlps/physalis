import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = new Proxy({}, { get: () => 'x' });

describe('[i18n:activity-en] the messages of activity and errors', () => {
  it.each(LOCALE_IDS)('[i18n:activity-en] every message of %s reads cleanly', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = [...Object.entries(catalog.activity), ...Object.entries(catalog.errors)];

    const broken = messages.filter(([, message]) => {
      const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS]) : message;
      return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
    });
    expect(broken).toEqual([]);
  });

  it('[i18n:activity-en] pt-BR matches original phrasing for representative entries', async () => {
    const { activity, errors } = await loadCatalog(LOCALES['pt-BR'], LOCALES.en);
    expect(activity.fieldPriority).toBe('a prioridade');
    expect(activity.changedField({ field: activity.fieldPriority })).toBe('alterou a prioridade');
    expect(activity.pathFromTo({ from: 'Casa', to: 'Trabalho' })).toBe('De Casa para Trabalho');
    expect(activity.writeRename({ from: 'A', to: 'B' })).toBe('de "A" para "B"');
    expect(errors.unauthenticated).toBe('A sessão não é válida.');
    expect(errors.taskChangedWhileChoosing({ ref: 'TASK-1' })).toBe('TASK-1 mudou enquanto você escolhia. Abra a tarefa e tente de novo.');
  });
});
