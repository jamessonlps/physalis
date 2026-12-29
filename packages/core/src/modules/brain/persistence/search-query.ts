import { sql, type SQL } from 'drizzle-orm';
import { SEARCH_CONFIGS } from '../../../shared/persistence/index.ts';
import { splitExclusions } from '../domain/search-exclusions.ts';
import { queryVariants } from '../domain/search-flexions.ts';

function inBothLanguages(text: string): SQL {
  const portuguese = [text, ...queryVariants(text)].map((variant) => sql`websearch_to_tsquery(${SEARCH_CONFIGS['pt-BR']}, ${variant}::text)`);
  return sql`(${sql.join([...portuguese, sql`websearch_to_tsquery(${SEARCH_CONFIGS.en}, ${text}::text)`], sql` || `)})`;
}

export function lexicalQuery(q: string): SQL {
  const { wanted, excluded } = splitExclusions(q);
  return sql`(${sql.join([inBothLanguages(wanted), ...excluded.map((text) => sql`(!! ${inBothLanguages(text)})`)], sql` && `)})`;
}

export function anyWordQuery(text: string): SQL {
  const words = (config: SQL): SQL => sql`replace(plainto_tsquery(${config}, ${text}::text)::text, '&', '|')::tsquery`;
  return sql`(${words(SEARCH_CONFIGS['pt-BR'])} || ${words(SEARCH_CONFIGS.en)})`;
}
