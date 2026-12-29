import type { Locale } from './locales.ts';
import { FORCED_LOCALE_GLOBAL } from './resolve.ts';

export function forceLocale(locale: Locale | undefined): void {
  Reflect.set(globalThis, FORCED_LOCALE_GLOBAL, locale);
}
