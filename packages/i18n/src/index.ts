import { loadCatalog } from './catalog.ts';
import { LOCALES, type Locale } from './locales.ts';
import type { Messages } from './messages.ts';
import { detectLocale } from './resolve.ts';
import { createTools } from './tools.ts';

export const locale: Locale = detectLocale();

export const m: Messages = await loadCatalog(LOCALES[locale], LOCALES.en);

export const intl = createTools(LOCALES[locale].intl);

export { LOCALE_IDS, LOCALES, isLocale, type Locale } from './locales.ts';
export type { Messages, PartialMessages } from './messages.ts';
export { matchLocale, resolveLocale } from './resolve.ts';
export { parseRich, type RichNode } from './rich.ts';
export { setLocale } from './set-locale.ts';
export type { MessageTools, PluralForms } from './tools.ts';
