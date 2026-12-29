import {
  SearchTasksPage,
  TaskSearchResult,
  type ExecutionContextInput,
  type SearchTasksInput,
} from '@physalis/contracts';
import { items, statuses, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { encodeCursor } from '../../../shared/domain/index.ts';
import { SearchCursorKey } from '../domain/cursor.ts';
import { normalizeSearchInput, type NormalizedSearch } from '../domain/search.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { assertListsExist } from '../../hierarchy/index.ts';
import { lexicalQuery } from './search-query.ts';
import {
  DEFAULT_SNIPPET_SEAM,
  snippetCutEnd,
  snippetCutStart,
  snippetHeadline,
  snippetOf,
  snippetSource,
  snippetTail,
  snippetUnescaped,
  type SnippetSeam,
} from './search-snippets.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { enrichSummaries } from '../../../shared/persistence/index.ts';
import { summaryWith, writerLocale } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

const SearchExtras = z.object({
  score: z.number().min(0),
  scoreText: z.string(),
  exact: z.boolean(),
  headline: z.string(),
  tail: z.string(),
  cutStart: z.boolean(),
  cutEnd: z.boolean(),
});

function afterKey(key: SearchCursorKey | null, exact: SQL<boolean>, score: SQL<number>): SQL | undefined {
  if (key === null) return undefined;
  const cursorExact = sql`${key.x}::boolean`;
  const cursorScore = sql`${key.r}::real`;
  return sql`(${exact} < ${cursorExact} or (${exact} = ${cursorExact} and (${score} < ${cursorScore} or (${score} = ${cursorScore} and ${items.id} > ${key.id}::uuid))))`;
}

function filterConditions(search: NormalizedSearch): (SQL | undefined)[] {
  return [
    search.listIds === null ? undefined : inArray(tasks.listId, [...search.listIds]),
    search.statusGroups === null ? undefined : inArray(statuses.group, [...search.statusGroups]),
    search.updatedFrom === null ? undefined : gte(items.updatedAt, new Date(search.updatedFrom)),
    search.updatedBefore === null ? undefined : lt(items.updatedAt, new Date(search.updatedBefore)),
  ];
}

export async function searchTasks(
  db: Database,
  context: ExecutionContextInput,
  input: SearchTasksInput,
  snippets: SnippetSeam = DEFAULT_SNIPPET_SEAM,
): Promise<SearchTasksPage> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.searchLexical, spanAttributes(ctx, FEATURES.search), async (span) => {
    const search = normalizeSearchInput(input);
    const query = lexicalQuery(search.q);
    const exact = sql<boolean>`(${items.ref} is not distinct from ${search.exactRef}::text)`;
    const score = sql<number>`ts_rank(${tasks.tsv}, ${query})`;
    const output = await inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      if (search.listIds !== null) await assertListsExist(tx, ctx.workspaceId, search.listIds);
      const locale = await writerLocale(tx, ctx);
      const ranked = tx
        .select({
          id: items.id,
          score: score.as('search_score'),
          scoreText: sql<string>`(${score})::text`.as('search_score_text'),
          exact: exact.as('search_exact'),
          position: sql<number>`row_number() over (order by ${exact} desc, ${score} desc, ${items.id} asc)`.as('search_position'),
          source: snippetSource().as('snippet_source'),
        })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .where(
          and(
            eq(items.workspaceId, ctx.workspaceId),
            isNull(items.deletedAt),
            isNull(items.archivedAt),
            or(sql`${tasks.tsv} @@ ${query}`, exact),
            ...filterConditions(search),
            afterKey(search.after, exact, score),
          ),
        )
        .orderBy(desc(exact), desc(score), asc(items.id))
        .limit(search.limit + 1)
        .as('ranked');
      const headlined = tx
        .select({
          id: ranked.id,
          score: ranked.score,
          scoreText: ranked.scoreText,
          exact: ranked.exact,
          source: ranked.source,
          headline: snippetHeadline(ranked.source, query, sql`${ranked.position} <= ${search.limit}`, locale).as('snippet_headline'),
        })
        .from(ranked)
        .limit(search.limit + 1)
        .as('headlined');
      const rows = await summaryWith(tx, {
        score: headlined.score,
        scoreText: headlined.scoreText,
        exact: headlined.exact,
        headline: snippetUnescaped(headlined.headline),
        tail: snippetTail(headlined.source, headlined.headline),
        cutStart: snippetCutStart(headlined.source, headlined.headline),
        cutEnd: snippetCutEnd(headlined.source, headlined.headline),
      })
        .innerJoin(headlined, eq(headlined.id, items.id))
        .where(eq(items.workspaceId, ctx.workspaceId))
        .orderBy(desc(headlined.exact), desc(headlined.score), asc(items.id));
      const page = rows.slice(0, search.limit);
      const hits = (await enrichSummaries(tx, ctx.workspaceId, page)).map((summary, index) => ({
        summary,
        extra: SearchExtras.parse(page[index]),
      }));
      const last = hits.at(-1);
      return {
        items: hits.map(({ summary, extra }) => TaskSearchResult.parse({ ...summary, score: extra.score, snippet: snippetOf(extra, snippets) })),
        nextCursor:
          rows.length > search.limit && last !== undefined
            ? encodeCursor(search.queryHash, SearchCursorKey.parse({ x: last.extra.exact, r: last.extra.scoreText, id: last.summary.id }))
            : null,
      };
    });
    const result = SearchTasksPage.parse(output);
    span.setAttribute(ATTRIBUTES.searchResultCount, result.items.length);
    span.setAttribute(
      ATTRIBUTES.searchResultRefs,
      result.items.map((item) => item.ref),
    );
    return result;
  });
}
