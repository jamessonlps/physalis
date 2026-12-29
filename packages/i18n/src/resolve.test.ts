import { afterEach, describe, expect, test, vi } from 'vitest';

import { LOCALE_IDS, LOCALES } from './locales.ts';
import { detectLocale, LOCALE_STORAGE_KEY, matchLocale, resolveLocale } from './resolve.ts';
import { forceLocale } from './testing.ts';

function browser({ stored, languages }: { stored?: string; languages: string[] }) {
  const values = new Map(stored === undefined ? [] : [[LOCALE_STORAGE_KEY, stored]]);
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem });
  vi.stubGlobal('navigator', { languages });
  return { setItem };
}

afterEach(() => {
  vi.unstubAllGlobals();
  forceLocale('pt-BR');
});

describe('[i18n:locale-resolution]', () => {
  test('[i18n:locale-resolution] the registry has English and pt-BR, each named in itself', () => {
    expect(LOCALE_IDS).toEqual(['en', 'pt-BR']);
    expect(LOCALES.en.name).toBe('English');
    expect(LOCALES['pt-BR'].name).toBe('Português (Brasil)');
  });

  test('[i18n:locale-resolution] the local copy wins over the browser, which wins over English', () => {
    expect(resolveLocale({ stored: 'en', languages: ['pt-BR'] })).toBe('en');
    expect(resolveLocale({ stored: null, languages: ['pt-BR'] })).toBe('pt-BR');
    expect(resolveLocale({ stored: null, languages: ['fr-FR'] })).toBe('en');
    expect(resolveLocale({ stored: null, languages: [] })).toBe('en');
  });

  test('[i18n:locale-resolution] the exact tag, then the language, in the order of the browser', () => {
    expect(matchLocale(['pt'])).toBe('pt-BR');
    expect(matchLocale(['pt-PT'])).toBe('pt-BR');
    expect(matchLocale(['PT-br'])).toBe('pt-BR');
    expect(matchLocale(['en-GB'])).toBe('en');
    expect(matchLocale(['fr', 'pt-PT', 'en'])).toBe('pt-BR');
    expect(matchLocale(['en-US', 'pt-BR'])).toBe('en');
    expect(matchLocale(['fr'])).toBeUndefined();
  });

  test('[i18n:locale-resolution] an invalid stored value is ignored', () => {
    for (const stored of ['fr', '', 'toString', 'pt', 3]) {
      expect(resolveLocale({ stored, languages: ['pt-BR'] })).toBe('pt-BR');
    }
  });

  test('[i18n:locale-resolution] the page reads the copy or the browser and never writes what it detected', () => {
    forceLocale(undefined);
    const { setItem } = browser({ languages: ['pt-PT'] });
    expect(detectLocale()).toBe('pt-BR');
    expect(setItem).not.toHaveBeenCalled();
    browser({ stored: 'en', languages: ['pt-BR'] });
    expect(detectLocale()).toBe('en');
  });

  test('[i18n:locale-resolution] a storage that throws does not break the page', () => {
    forceLocale(undefined);
    vi.stubGlobal('navigator', { languages: ['pt-BR'] });
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
    });
    expect(detectLocale()).toBe('pt-BR');
  });

  test('[i18n:locale-resolution] the forced language of the tests wins', () => {
    browser({ stored: 'en', languages: ['en'] });
    forceLocale('pt-BR');
    expect(detectLocale()).toBe('pt-BR');
  });
});
