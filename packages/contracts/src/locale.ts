import './zod-runtime.ts';
import { z } from 'zod';

export const LOCALES = ['en', 'pt-BR'] as const;

export const Locale = z.enum(LOCALES);
export type Locale = z.infer<typeof Locale>;

export const DEFAULT_LOCALE = 'en' satisfies Locale;
