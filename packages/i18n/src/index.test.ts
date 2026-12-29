import { describe, expect, test } from 'vitest';

import { intl, locale, m, setLocale } from './index.ts';

describe('[i18n:locale-resolution] the entry of the package', () => {
  test('[i18n:locale-resolution] the tests read English, with the catalog and the formats ready on import', () => {
    expect(locale).toBe('en');
    expect(m.shell.pageNotFoundTitle).toBe('Page not found');
    expect(intl.number(1284)).toBe('1,284');
    expect(setLocale).toBeTypeOf('function');
  });
});
