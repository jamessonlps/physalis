import { isLocale, LOCALE_IDS, type Locale } from './locales.ts';

export const LOCALE_STORAGE_KEY = 'physalis:locale';

export const FORCED_LOCALE_GLOBAL = 'PHYSALIS_LOCALE';

const DEFAULT_LOCALE: Locale = 'en';

function primaryOf(tag: string): string {
  return tag.toLowerCase().replace(/-.*/, '');
}

export function matchLocale(languages: readonly string[]): Locale | undefined {
  for (const language of languages) {
    const exact = LOCALE_IDS.find((locale) => locale.toLowerCase() === language.toLowerCase());
    const match = exact ?? LOCALE_IDS.find((locale) => primaryOf(locale) === primaryOf(language));
    if (match) return match;
  }
  return undefined;
}

export function resolveLocale({ stored, languages }: { stored: unknown; languages: readonly string[] }): Locale {
  return isLocale(stored) ? stored : (matchLocale(languages) ?? DEFAULT_LOCALE);
}

export function readStoredLocale(): string | null {
  try {
    return globalThis.localStorage.getItem(LOCALE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function detectLocale(): Locale {
  const forced: unknown = Reflect.get(globalThis, FORCED_LOCALE_GLOBAL);
  if (isLocale(forced)) return forced;
  return resolveLocale({ stored: readStoredLocale(), languages: globalThis.navigator.languages });
}
