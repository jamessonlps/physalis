import { describe, expect, it } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';

const NUMERIC = new Set(['count', 'days', 'minutes', 'seq']);
const PARAMETERS = (count: number) =>
  new Proxy({}, { get: (_target, key) => (key === 'youOnly' ? false : typeof key === 'string' && NUMERIC.has(key) ? count : 'x') });

describe('[i18n:docs-en] the messages of docs', () => {
  it.each(LOCALE_IDS)('[i18n:docs-en] every message of %s reads with 0, 1 and 2', async (locale) => {
    const { docs } = await loadCatalog(LOCALES[locale], LOCALES.en);
    const messages: [string, unknown][] = Object.entries(docs);

    for (const count of [0, 1, 2]) {
      const broken = messages.filter(([, message]) => {
        const text: unknown = typeof message === 'function' ? Reflect.apply(message, undefined, [PARAMETERS(count)]) : message;
        return typeof text !== 'string' || text.trim() === '' || text.includes('undefined') || text.includes('NaN');
      });
      expect(broken).toEqual([]);
    }
  });

  it('[i18n:docs-en] you alone take the plural verb in English, and Portuguese agrees with the count', async () => {
    const en = await loadCatalog(LOCALES.en, LOCALES.en);
    const pt = await loadCatalog(LOCALES['pt-BR'], LOCALES.en);

    expect(en.docs.editing({ count: 1, youOnly: true })).toBe('<names/> are editing');
    expect(en.docs.editing({ count: 1, youOnly: false })).toBe('<names/> is editing');
    expect(pt.docs.editing({ count: 1, youOnly: true })).toBe('<names/> está editando');
  });
});
