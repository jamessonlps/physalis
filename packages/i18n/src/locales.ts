import type { LocaleDefinition } from './catalog.ts';

export const LOCALES = {
  en: { name: 'English', intl: 'en-US', complete: true, load: () => import('./en/index.ts') },
  'pt-BR': { name: 'Português (Brasil)', intl: 'pt-BR', complete: true, load: () => import('./pt-BR/index.ts') },
} as const satisfies Record<string, LocaleDefinition>;

export type Locale = keyof typeof LOCALES;

export function isLocale(value: unknown): value is Locale {
  return typeof value === 'string' && Object.hasOwn(LOCALES, value);
}

export const LOCALE_IDS: readonly Locale[] = Object.keys(LOCALES).filter(isLocale);
