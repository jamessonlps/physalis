import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = (count: number) =>
  new Proxy({}, { get: (_target, key) => (['count', 'total', 'closed', 'days', 'entries', 'comments'].includes(String(key)) ? count : 'x') });

describe('[i18n:tasks-en] the messages of tasks', () => {
  it.each(LOCALE_IDS)('[i18n:tasks-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = Object.entries(catalog.tasks);

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });
});
