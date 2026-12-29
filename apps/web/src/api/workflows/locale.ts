import { locale, setLocale, type Locale } from '@physalis/i18n';

export const activeLocale: Locale = locale;

export function syncLocale(chosen: Locale): void {
  if (chosen !== locale) setLocale(chosen);
}
