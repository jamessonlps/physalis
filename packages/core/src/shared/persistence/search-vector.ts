import type { Locale } from '@physalis/contracts';
import { sql, type SQL } from 'drizzle-orm';
import { SEARCH_DESCRIPTION_LIMIT } from '../domain/search-limits.ts';

export const SEARCH_CONFIGS = {
  'pt-BR': sql`'physalis_pt'::regconfig`,
  en: sql`'physalis_en'::regconfig`,
} as const satisfies Record<Locale, SQL>;

export function textVector(text: SQL): SQL {
  return sql`(to_tsvector(${SEARCH_CONFIGS['pt-BR']}, ${text}) || to_tsvector(${SEARCH_CONFIGS.en}, ${text}))`;
}

export function searchVector(title: string, descriptionMd: string): SQL {
  return sql`setweight(${textVector(sql`${title}::text`)}, 'A') || setweight(${textVector(sql`left(${descriptionMd}::text, ${SEARCH_DESCRIPTION_LIMIT}::integer)`)}, 'B')`;
}
