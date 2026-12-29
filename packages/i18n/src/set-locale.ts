import type { Locale } from './locales.ts';
import { LOCALE_STORAGE_KEY, readStoredLocale } from './resolve.ts';

export function setLocale(locale: Locale): boolean {
  try {
    globalThis.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    return false;
  }
  if (readStoredLocale() !== locale) return false;
  globalThis.location.reload();
  return true;
}
