import { describe, expect, test } from 'vitest';

import { loadCatalog } from './catalog.ts';
import { LOCALE_IDS, LOCALES } from './locales.ts';
import { parseRich, type RichNode } from './rich.ts';

const SAMPLES: unknown[] = [0, 1, 2, '2', ['a', 'b']];

function markNames(nodes: RichNode[]): string[] {
  return nodes.flatMap((node) => (node.kind === 'mark' ? [node.name, ...markNames(node.children)] : []));
}

function textsOf(message: unknown): string[] {
  if (typeof message === 'string') return [message];
  if (typeof message !== 'function') throw new TypeError('a message is a string or a function');
  return SAMPLES.flatMap((sample) => {
    try {
      const text: unknown = Reflect.apply(message, undefined, [new Proxy({}, { get: () => sample })]);
      return typeof text === 'string' ? [text] : [];
    } catch {
      return [];
    }
  });
}

async function describeCatalog(locale: (typeof LOCALE_IDS)[number]) {
  const catalog = await loadCatalog(LOCALES[locale], LOCALES.en);
  return new Map(
    Object.entries(catalog).flatMap(([area, messages]) =>
      Object.entries(messages).map(([key, message]: [string, unknown]) => {
        const texts = textsOf(message);
        const marks = [...new Set(texts.flatMap((text) => markNames(parseRich(text))))].sort();
        const empty = texts.length === 0 || texts.some((text) => text.trim() === '');
        return [`${area}.${key}`, { kind: typeof message, marks, empty }] as const;
      }),
    ),
  );
}

describe('[i18n:catalog-parity]', () => {
  test('[i18n:catalog-parity] English has messages and none is empty', async () => {
    const english = await describeCatalog('en');
    expect(english.size).toBeGreaterThan(0);
    expect([...english].filter(([, message]) => message.empty)).toEqual([]);
  });

  test.each(LOCALE_IDS.filter((locale) => locale !== 'en'))(
    '[i18n:catalog-parity] %s has the keys, the kinds and the marks of English, none empty',
    async (locale) => {
      expect(await describeCatalog(locale)).toEqual(await describeCatalog('en'));
    },
  );

  test('[i18n:catalog-parity] every area exists in both languages', async () => {
    const english = await loadCatalog(LOCALES.en, LOCALES.en);
    const portuguese = await loadCatalog(LOCALES['pt-BR'], LOCALES.en);
    expect(Object.keys(portuguese)).toEqual(Object.keys(english));
    expect(Object.keys(english)).toHaveLength(23);
  });
});
