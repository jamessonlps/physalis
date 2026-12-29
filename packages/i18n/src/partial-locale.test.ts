import { describe, expect, test, vi } from 'vitest';

import { loadCatalog, type LocaleDefinition } from './catalog.ts';
import { LOCALES } from './locales.ts';

const partial: LocaleDefinition = {
  name: 'Test',
  intl: 'de-DE',
  complete: false,
  load: () =>
    Promise.resolve({
      default: (tools) => ({ shell: { pageNotFoundTitle: `Seite ${tools.number(1284)}` } }),
    }),
};

describe('[i18n:partial-locale]', () => {
  test('[i18n:partial-locale] what is missing comes out in English, what exists in the language', async () => {
    const catalog = await loadCatalog(partial, LOCALES.en);
    expect(catalog.shell.pageNotFoundTitle).toBe('Seite 1.284');
    expect(catalog.shell.taskNotFoundTitle).toBe('Task not found');
    expect(catalog.shell.searchRef({ ref: 'TASK-1' })).toBe('Search TASK-1');
    expect(catalog.common.goToMyWork).toBe('Go to My work');
  });

  test('[i18n:partial-locale] the English catalog is not changed by the merge', async () => {
    await loadCatalog(partial, LOCALES.en);
    expect((await loadCatalog(LOCALES.en, LOCALES.en)).shell.pageNotFoundTitle).toBe('Page not found');
  });

  test('[i18n:partial-locale] a complete language does not download English', async () => {
    const load = vi.fn(LOCALES.en.load);
    await loadCatalog(LOCALES['pt-BR'], { ...LOCALES.en, load });
    expect(load).not.toHaveBeenCalled();
  });

  test('[i18n:partial-locale] an area the catalog does not know is ignored', async () => {
    const unknownArea: LocaleDefinition = {
      ...partial,
      load: () => Promise.resolve({ default: () => Object.fromEntries([['nothing', {}]]) }),
    };
    expect(await loadCatalog(unknownArea, LOCALES.en)).not.toHaveProperty('nothing');
  });
});
