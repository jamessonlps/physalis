import { afterEach, describe, expect, test, vi } from 'vitest';

import { LOCALE_STORAGE_KEY } from './resolve.ts';
import { setLocale } from './set-locale.ts';

const reload = vi.fn();

function storage({ write }: { write: 'keeps' | 'ignores' | 'throws' }) {
  const values = new Map<string, string>();
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (write === 'throws') throw new Error('quota');
      if (write === 'keeps') values.set(key, value);
    },
  });
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
  reload.mockReset();
});

describe('[i18n:set-locale]', () => {
  test('[i18n:set-locale] writes the copy, reads it back and reloads once', () => {
    const values = storage({ write: 'keeps' });
    reload.mockImplementation(() => {
      expect(values.get(LOCALE_STORAGE_KEY)).toBe('en');
    });
    expect(setLocale('en')).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  test.each(['ignores', 'throws'] as const)('[i18n:set-locale] a storage that %s the write does not reload', (write) => {
    storage({ write });
    expect(setLocale('en')).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});
