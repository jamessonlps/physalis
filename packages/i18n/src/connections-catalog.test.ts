import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const PARAMETERS = (count: number) => new Proxy({}, { get: (_target, key) => (key === 'count' ? count : 'x') });

describe('[i18n:connections-en] the messages of connections, common and account', () => {
  it.each(LOCALE_IDS)('[i18n:connections-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = [...Object.entries(catalog.connections), ...Object.entries(catalog.common), ...Object.entries(catalog.account)];

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined');
      });
      expect(broken).toEqual([]);
    }
  });

  it('[i18n:connections-en] zero is plural in both languages', async () => {
    for (const locale of LOCALE_IDS) {
      const { connections } = await loadCatalog(LOCALES[locale], LOCALES.en);
      expect(connections.createdItems({ count: 0 })).toBe(locale === 'en' ? '0 items created' : '0 itens criados');
    }
  });
});
