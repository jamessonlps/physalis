import type { Locale, SnippetPart } from '@physalis/contracts';
import { tasks } from '@physalis/db';
import { createLogger } from '@physalis/telemetry';
import { sql, type Column, type SQL } from 'drizzle-orm';
import { SEARCH_DESCRIPTION_LIMIT } from '../../../shared/domain/index.ts';
import { SEARCH_CONFIGS } from '../../../shared/persistence/index.ts';
import {
  parseSnippet,
  SNIPPET_ESCAPE_CHARS,
  SNIPPET_ESCAPED_CHARS,
  SNIPPET_MARKED_PATTERN,
  SNIPPET_MARKER_CHARS,
  SNIPPET_STRIPPED_CHARS,
  SNIPPET_TAIL_PATTERN,
  SnippetFormatError,
  snippetHeadlineOptions,
  type RawSnippet,
} from '../domain/search-snippet.ts';

export function snippetSource(text: SQL | Column = tasks.descriptionMd): SQL<string> {
  return sql<string>`translate(translate(left(${text}, ${SEARCH_DESCRIPTION_LIMIT}::integer), ${SNIPPET_STRIPPED_CHARS}::text, ''::text), ${SNIPPET_ESCAPED_CHARS}::text, ${SNIPPET_ESCAPE_CHARS}::text)`;
}

export function snippetHeadline(source: SQL | SQL.Aliased, query: SQL, within: SQL, locale: Locale): SQL<string | null> {
  const headline = (config: SQL): SQL => sql`ts_headline(${config}, ${source}, ${query}, ${snippetHeadlineOptions()}::text)`;
  const [first, second] = locale === 'en' ? [SEARCH_CONFIGS.en, SEARCH_CONFIGS['pt-BR']] : [SEARCH_CONFIGS['pt-BR'], SEARCH_CONFIGS.en];
  return sql<string | null>`case when ${within} then coalesce(substring(${headline(first)} from ${SNIPPET_MARKED_PATTERN}::text), ${headline(second)}) end`;
}

export function snippetUnescaped(headline: SQL | SQL.Aliased): SQL<string> {
  return sql<string>`translate(${headline}, ${SNIPPET_ESCAPE_CHARS}::text, ${SNIPPET_ESCAPED_CHARS}::text)`;
}

function plainOf(headline: SQL | SQL.Aliased): SQL<string> {
  return sql<string>`translate(${headline}, ${SNIPPET_MARKER_CHARS}::text, ''::text)`;
}

export function snippetCutStart(source: SQL | SQL.Aliased, headline: SQL | SQL.Aliased): SQL<boolean> {
  return sql<boolean>`left(${source}, strpos(${source}, ${plainOf(headline)}) - 1) ~ '[^[:space:][:punct:]]'`;
}

export function snippetTail(source: SQL | SQL.Aliased, headline: SQL | SQL.Aliased): SQL<string> {
  return sql<string>`coalesce(substring(${afterPlain(source, headline)} from ${SNIPPET_TAIL_PATTERN}::text), '')`;
}

export function snippetCutEnd(source: SQL | SQL.Aliased, headline: SQL | SQL.Aliased): SQL<boolean> {
  return sql<boolean>`regexp_replace(${afterPlain(source, headline)}, ${SNIPPET_TAIL_PATTERN}::text, ''::text) ~ '[^[:space:][:punct:]]'`;
}

function afterPlain(source: SQL | SQL.Aliased, headline: SQL | SQL.Aliased): SQL<string> {
  return sql<string>`substr(${source}, strpos(${source}, ${plainOf(headline)}) + char_length(${plainOf(headline)}))`;
}

export interface SnippetSeam {
  readonly parse: (raw: RawSnippet) => SnippetPart[] | null;
  readonly logger: Pick<ReturnType<typeof createLogger>, 'warn'>;
}

export const DEFAULT_SNIPPET_SEAM: SnippetSeam = { parse: parseSnippet, logger: createLogger() };

export function snippetOf(raw: RawSnippet, seam: SnippetSeam): SnippetPart[] | null {
  try {
    return seam.parse(raw);
  } catch (error) {
    if (!(error instanceof SnippetFormatError)) throw error;
    seam.logger.warn({ feature: 'search' }, 'malformed search snippet: the result goes on without a snippet');
    return null;
  }
}
