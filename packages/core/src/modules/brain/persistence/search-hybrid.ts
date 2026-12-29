import { forbidden, SearchPage, type ExecutionContext, type ExecutionContextInput, type Locale, type SearchInput, type SnippetPart } from '@physalis/contracts';
import { docs, items, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, createLogger, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, parseContext } from '../../../shared/domain/index.ts';
import type { SearchScope } from '../domain/results.ts';
import {
  assertCursorLayers,
  chunkBody,
  fuseCandidates,
  normalizeHybridSearch,
  pageOfFusion,
  searchLayers,
  semanticLead,
  type CandidateList,
  type FusedHit,
  type NormalizedHybridSearch,
  type SemanticOutcome,
} from '../domain/search-fusion.ts';
import type { RawSnippet } from '../domain/search-snippet.ts';
import { assertActorInWorkspace, readTokenScope } from '../../../shared/persistence/index.ts';
import { assertListsExist } from '../../hierarchy/index.ts';
import type { EmbeddingPort } from './embedding-port.ts';
import {
  chunkTexts,
  consultableSpace,
  exactRefHit,
  lexicalDocCandidates,
  lexicalTaskCandidates,
  semanticCandidates,
  wantsDocs,
  type ConsultableSpace,
} from './search-candidates.ts';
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
import { summaryWith, visibleTask, writerLocale } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';

export interface HybridSearchDeps {
  readonly queryPort: () => EmbeddingPort | undefined;
  readonly semanticTimeoutMs: number;
  readonly snippets?: SnippetSeam;
}

class SemanticTimeout extends Error {
  override readonly name = 'SemanticTimeout';

  constructor() {
    super('the semantic layer timed out');
  }
}

class QueryDimensionError extends Error {
  override readonly name = 'QueryDimensionError';

  constructor() {
    super('the query vector does not have the dimension of the space');
  }
}

async function withDeadline<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new SemanticTimeout());
      reject(new SemanticTimeout());
    }, timeoutMs);
  });
  const running = run(controller.signal);
  running.catch(() => undefined);
  try {
    return await Promise.race([running, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

interface LexicalPhase {
  readonly scope: SearchScope | null;
  readonly lists: CandidateList[];
  readonly exact: Awaited<ReturnType<typeof exactRefHit>>;
  readonly spaces: ConsultableSpace[];
}

async function lexicalPhase(db: Database, ctx: ExecutionContext, search: NormalizedHybridSearch, given: SearchScope | undefined, port: EmbeddingPort | undefined): Promise<LexicalPhase> {
  return inTransaction(db, async (tx) => {
    await assertActorInWorkspace(tx, ctx);
    const scope = given ?? (await readTokenScope(tx, ctx));
    if (search.listIds !== null) await assertListsExist(tx, ctx.workspaceId, search.listIds);
    const query = lexicalQuery(search.q);
    const lists: CandidateList[] = [];
    if (search.kinds.includes('task')) lists.push({ layer: 'lexical', candidates: await lexicalTaskCandidates(tx, ctx.workspaceId, search, scope, query) });
    if (wantsDocs(search)) lists.push({ layer: 'lexical', candidates: await lexicalDocCandidates(tx, ctx.workspaceId, search, scope, query) });
    const exact = await exactRefHit(tx, ctx.workspaceId, search, scope);
    const spaces: ConsultableSpace[] = [];
    for (const config of port === undefined ? [] : [port.spaces.cloud, port.spaces.local]) {
      if (config === null) continue;
      const space = await consultableSpace(tx, ctx.workspaceId, config);
      if (space !== null && !spaces.some((known) => known.id === space.id)) spaces.push(space);
    }
    return { scope, lists, exact, spaces };
  });
}

function semanticLayer(
  db: Database,
  ctx: ExecutionContext,
  search: NormalizedHybridSearch,
  scope: SearchScope | null,
  port: EmbeddingPort,
  space: ConsultableSpace,
  timeoutMs: number,
): Promise<{ readonly outcome: SemanticOutcome; readonly list: CandidateList | null }> {
  return withSpan(SPAN_NAMES.searchSemantic, spanAttributes(ctx, FEATURES.search), async (span) => {
    try {
      const candidates = await withDeadline(timeoutMs, async (signal) => {
        const vectors = await port.embed([search.q], space.config, { context: ctx, spaceIds: [], signal });
        const vector = vectors[0];
        if (vectors.length !== 1 || vector === undefined || vector.length !== space.config.dimension) throw new QueryDimensionError();
        return semanticCandidates(db, ctx.workspaceId, space.id, vector, search, scope);
      });
      span.setAttribute(ATTRIBUTES.searchCandidateCount, candidates.length);
      span.setAttribute(ATTRIBUTES.searchDegraded, false);
      return { outcome: 'ok', list: { layer: 'semantic', candidates } };
    } catch {
      span.setAttribute(ATTRIBUTES.searchDegraded, true);
      createLogger().warn({ feature: FEATURES.search }, 'semantic layer unavailable: the search went on without it');
      return { outcome: 'failed', list: null };
    }
  });
}

const RawRow = z.object({ headline: z.string(), tail: z.string(), cutStart: z.boolean(), cutEnd: z.boolean() });

const HeadlineRow = z.object({ id: z.uuid(), headline: z.string(), tail: z.string(), cut_start: z.boolean(), cut_end: z.boolean() });

async function headlinesOf(tx: Transaction, query: SQL, sources: SQL, locale: Locale): Promise<Map<string, RawSnippet>> {
  const result = await tx.execute(sql`
    select h.id, ${snippetUnescaped(sql`h.headline`)} as headline, ${snippetTail(sql`h.source`, sql`h.headline`)} as tail,
      ${snippetCutStart(sql`h.source`, sql`h.headline`)} as cut_start, ${snippetCutEnd(sql`h.source`, sql`h.headline`)} as cut_end
    from (select s.id, s.source, ${snippetHeadline(sql`s.source`, query, sql`true`, locale)} as headline from (${sources}) s offset 0) h`);
  return new Map(
    result.rows.map((row) => HeadlineRow.parse(row)).map((row) => [row.id, { headline: row.headline, tail: row.tail, cutStart: row.cut_start, cutEnd: row.cut_end }]),
  );
}

const DocHitRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  revision: z.int(),
  updatedAt: z.date(),
  spaceId: z.uuid().nullable(),
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
});

function locationOf(row: z.infer<typeof DocHitRow>): unknown {
  if (row.spaceId !== null) return { kind: 'space', id: row.spaceId };
  if (row.folderId !== null) return { kind: 'folder', id: row.folderId };
  return { kind: 'list', id: row.listId };
}

function hydrate(db: Database, ctx: ExecutionContext, search: NormalizedHybridSearch, hits: readonly FusedHit[], seam: SnippetSeam): Promise<unknown[]> {
  return inTransaction(db, async (tx) => {
    const query = lexicalQuery(search.q);
    const locale = await writerLocale(tx, ctx);
    const taskIds = hits.filter((hit) => hit.kind === 'task').map((hit) => hit.id);
    const docHits = hits.filter((hit) => hit.kind === 'doc');
    const byId = new Map<string, Record<string, unknown>>();

    if (taskIds.length > 0) {
      const sourced = tx
        .select({ id: items.id, source: snippetSource().as('snippet_source') })
        .from(items)
        .innerJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
        .where(and(eq(items.workspaceId, ctx.workspaceId), inArray(items.id, taskIds)))
        .limit(taskIds.length)
        .as('sourced');
      const headlined = tx
        .select({ id: sourced.id, source: sourced.source, headline: snippetHeadline(sourced.source, query, sql`true`, locale).as('snippet_headline') })
        .from(sourced)
        .limit(taskIds.length)
        .as('headlined');
      const rows = await summaryWith(tx, {
        headline: snippetUnescaped(headlined.headline),
        tail: snippetTail(headlined.source, headlined.headline),
        cutStart: snippetCutStart(headlined.source, headlined.headline),
        cutEnd: snippetCutEnd(headlined.source, headlined.headline),
      })
        .innerJoin(headlined, eq(headlined.id, items.id))
        .where(visibleTask(ctx.workspaceId));
      const summaries = await enrichSummaries(tx, ctx.workspaceId, rows);
      summaries.forEach((summary, index) => {
        byId.set(summary.id, { kind: 'task', ...summary, snippet: snippetOf(RawRow.parse(rows[index]), seam) });
      });
    }

    if (docHits.length > 0) {
      const rows = (
        await tx
          .select({
            id: items.id,
            ref: items.ref,
            title: items.title,
            revision: items.revision,
            updatedAt: items.updatedAt,
            spaceId: docs.spaceId,
            folderId: docs.folderId,
            listId: docs.listId,
          })
          .from(items)
          .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
          .where(and(visibleTask(ctx.workspaceId), inArray(items.id, docHits.map((hit) => hit.id))))
      ).map((row) => DocHitRow.parse(row));
      const lexicalChunks = new Set(docHits.flatMap((hit) => (hit.chunks.lexical === undefined ? [] : [hit.chunks.lexical])));
      const semanticChunks = new Set(docHits.flatMap((hit) => (hit.chunks.lexical === undefined && hit.chunks.semantic !== undefined ? [hit.chunks.semantic] : [])));
      const texts = await chunkTexts(tx, ctx.workspaceId, [...lexicalChunks, ...semanticChunks]);
      const lexicalBodies = texts.filter((chunk) => lexicalChunks.has(chunk.id)).map((chunk) => ({ id: chunk.itemId, body: chunkBody(chunk.text) }));
      const snippets = new Map<string, SnippetPart[] | null>(texts.filter((chunk) => semanticChunks.has(chunk.id)).map((chunk) => [chunk.itemId, semanticLead(chunkBody(chunk.text))]));
      if (lexicalBodies.length > 0) {
        const headlines = await headlinesOf(
          tx,
          query,
          sql`select body_rows.id, ${snippetSource(sql`body_rows.body`)} as source from jsonb_to_recordset(${JSON.stringify(lexicalBodies)}::jsonb) as body_rows(id uuid, body text)`,
          locale,
        );
        for (const [id, raw] of headlines) snippets.set(id, snippetOf(raw, seam));
      }
      for (const row of rows) {
        byId.set(row.id, {
          kind: 'doc',
          id: row.id,
          ref: row.ref,
          title: row.title,
          location: locationOf(row),
          revision: row.revision,
          updatedAt: row.updatedAt.toISOString(),
          snippet: snippets.get(row.id) ?? null,
        });
      }
    }

    return hits.flatMap((hit) => {
      const found = byId.get(hit.id);
      return found === undefined ? [] : [{ ...found, score: hit.score, matched: [...hit.matched] }];
    });
  });
}

export function searchHybrid(db: Database, context: ExecutionContextInput, input: SearchInput, scope: SearchScope | undefined, deps: HybridSearchDeps): Promise<SearchPage> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.searchHybrid, spanAttributes(ctx, FEATURES.search), async (span) => {
    if (ctx.tokenId !== undefined && scope !== undefined) throw new DomainFailure(forbidden());
    const search = normalizeHybridSearch(input);
    const port = deps.queryPort();
    const lexical = await lexicalPhase(db, ctx, search, scope, port);
    const reader = lexical.scope;
    const semantic =
      port === undefined ? [] : await Promise.all(lexical.spaces.map((space) => semanticLayer(db, ctx, search, reader, port, space, deps.semanticTimeoutMs)));
    const lists = [...lexical.lists, ...semantic.flatMap((layer) => (layer.list === null ? [] : [layer.list]))];
    const { degraded, layers } = searchLayers(semantic.map((layer) => layer.outcome));
    assertCursorLayers(search.after, layers);
    const fused = fuseCandidates(lists, lexical.exact);
    const page = pageOfFusion(fused, search, layers);
    const hydrated = await hydrate(db, ctx, search, page.hits, deps.snippets ?? DEFAULT_SNIPPET_SEAM);
    const result = SearchPage.parse({ items: hydrated, nextCursor: page.nextCursor, degraded, layers });
    span.setAttribute(ATTRIBUTES.searchResultCount, result.items.length);
    span.setAttribute(
      ATTRIBUTES.searchResultRefs,
      result.items.map((item) => item.ref),
    );
    span.setAttribute(ATTRIBUTES.searchResultLayers, layers);
    span.setAttribute(ATTRIBUTES.searchDegraded, degraded);
    span.setAttribute(
      ATTRIBUTES.searchCandidateCount,
      lists.reduce((total, list) => total + list.candidates.length, 0),
    );
    return result;
  });
}
