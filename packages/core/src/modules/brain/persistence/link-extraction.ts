import { randomBytes } from 'node:crypto';
import { LINK_SWEEP_BATCH_SIZE, LINK_SWEEP_MAX_ITEMS } from '@physalis/contracts';
import { comments, docs, items, links, projectionState, tasks, type Database } from '@physalis/db';
import { ATTRIBUTES, NO_SESSION, SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { resolveTraceId } from '../../../shared/domain/index.ts';
import {
  extractSourceReferences,
  LINK_GENERATION,
  LINK_TRANSFORM_VERSION,
  linkInputsHash,
  planLinkChanges,
  wikilinkKey,
  type ExtractedReferences,
  type LinkSource,
} from '../domain/link-extraction.ts';
import type { Executor } from './embedding-spaces.ts';
import type { JobLog } from '../../../queue/index.ts';
import { LINK } from '../../../queue/index.ts';
import { FEATURES } from '../../../shared/persistence/index.ts';
import { inTransaction, notifyLinksChanged } from '../../../shared/persistence/index.ts';

const PROJECTION = 'links';

export type LinkOutcome = 'published' | 'unchanged' | 'discarded';

export class LinkExtractionError extends Error {
  override readonly name = 'LinkExtractionError';

  constructor() {
    super('link extraction failed for some item');
  }
}

const ItemRow = z.object({ type: z.enum(['task', 'doc']), revision: z.int(), updatedAt: z.date() });
const TaskRow = z.object({ descriptionMd: z.string() });
const DocRow = z.object({ projectionMd: z.string(), projectionRevision: z.int() });

interface ItemSource {
  readonly source: LinkSource;
  readonly sourceRevision: number;
  readonly latestTouch: Date | null;
}

async function readItemSource(executor: Executor, workspaceId: string, itemId: string): Promise<ItemSource | null> {
  const [found] = await executor
    .select({ type: items.type, revision: items.revision, updatedAt: items.updatedAt })
    .from(items)
    .where(
      and(eq(items.workspaceId, workspaceId), eq(items.id, itemId), inArray(items.type, ['task', 'doc']), isNull(items.deletedAt), isNull(items.archivedAt)),
    );
  if (found === undefined) return null;
  const item = ItemRow.parse(found);
  const commentRows = await executor
    .select({
      id: comments.id,
      bodyMd: comments.bodyMd,
      deleted: sql<boolean>`${comments.deletedAt} is not null`,
      touched: sql`greatest(${comments.createdAt}, ${comments.editedAt}, ${comments.deletedAt})`.mapWith(comments.createdAt),
    })
    .from(comments)
    .where(and(eq(comments.workspaceId, workspaceId), eq(comments.itemId, itemId)))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  const touches = commentRows.map((row) => row.touched.getTime());

  if (item.type === 'task') {
    const [row] = await executor
      .select({ descriptionMd: tasks.descriptionMd })
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.itemId, itemId)));
    return {
      source: {
        kind: 'task',
        bodyMd: TaskRow.parse(row).descriptionMd,
        comments: commentRows.filter((comment) => !comment.deleted).map(({ id, bodyMd }) => ({ id, bodyMd })),
      },
      sourceRevision: item.revision,
      latestTouch: touches.length === 0 ? null : new Date(Math.max(...touches)),
    };
  }
  const [row] = await executor
    .select({ projectionMd: docs.projectionMd, projectionRevision: docs.projectionRevision })
    .from(docs)
    .where(and(eq(docs.workspaceId, workspaceId), eq(docs.itemId, itemId)));
  const doc = DocRow.parse(row);
  return {
    source: { kind: 'doc', bodyMd: doc.projectionMd, comments: [] },
    sourceRevision: doc.projectionRevision,
    latestTouch: new Date(Math.max(item.updatedAt.getTime(), ...touches)),
  };
}

const TargetRow = z.object({ id: z.uuid(), ref: z.string(), title: z.string() });

async function resolveTargets(executor: Executor, workspaceId: string, itemId: string, references: ExtractedReferences): Promise<string[]> {
  const byRef = new Map<string, string>();
  if (references.refs.length > 0) {
    const rows = await executor
      .select({ id: items.id, ref: items.ref, title: items.title })
      .from(items)
      .where(and(eq(items.workspaceId, workspaceId), inArray(items.ref, [...references.refs]), inArray(items.type, ['task', 'doc']), isNull(items.deletedAt)));
    for (const row of rows.map((candidate) => TargetRow.parse(candidate))) byRef.set(row.ref, row.id);
  }
  const byTitle = new Map<string, string[]>();
  if (references.wikilinks.length > 0) {
    const rows = await executor
      .select({ id: items.id, ref: items.ref, title: items.title })
      .from(items)
      .where(
        and(
          eq(items.workspaceId, workspaceId),
          eq(items.type, 'doc'),
          isNull(items.deletedAt),
          inArray(sql<string>`lower(${items.title})`, [...references.wikilinks]),
        ),
      );
    for (const row of rows.map((candidate) => TargetRow.parse(candidate))) {
      const key = wikilinkKey(row.title);
      byTitle.set(key, [...(byTitle.get(key) ?? []), row.id]);
    }
  }
  const targets = new Set<string>();
  for (const ref of references.refs) {
    const id = byRef.get(ref);
    if (id !== undefined) targets.add(id);
  }
  for (const key of references.wikilinks) {
    const candidates = byTitle.get(key) ?? [];
    const [only] = candidates;
    if (candidates.length === 1 && only !== undefined) targets.add(only);
  }
  targets.delete(itemId);
  return [...targets];
}

async function currentTargets(executor: Executor, workspaceId: string, itemId: string): Promise<string[]> {
  const rows = await executor
    .select({ toItemId: links.toItemId })
    .from(links)
    .where(and(eq(links.workspaceId, workspaceId), eq(links.fromItemId, itemId), eq(links.kind, 'mentions'), eq(links.category, 'extracted')))
    .orderBy(asc(links.toItemId));
  return rows.map((row) => z.uuid().parse(row.toItemId));
}

const PublishedRow = z.object({ publishedRevision: z.int(), publishedGeneration: z.int(), inputsHash: z.string(), publishedAt: z.date() });

interface Published {
  readonly revision: number;
  readonly generation: number;
  readonly inputsHash: string;
  readonly at: Date;
}

interface Capture extends ItemSource {
  readonly hash: string;
  readonly desired: readonly string[];
  readonly current: readonly string[];
  readonly published: Published | null;
}

async function capture(executor: Executor, workspaceId: string, itemId: string): Promise<Capture | null> {
  const item = await readItemSource(executor, workspaceId, itemId);
  if (item === null) return null;
  const [state] = await executor
    .select({
      publishedRevision: projectionState.publishedRevision,
      publishedGeneration: projectionState.publishedGeneration,
      inputsHash: projectionState.inputsHash,
      publishedAt: projectionState.publishedAt,
    })
    .from(projectionState)
    .where(and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, itemId), eq(projectionState.projection, PROJECTION)));
  const parsed = PublishedRow.safeParse(state);
  return {
    ...item,
    hash: linkInputsHash(item.source),
    desired: await resolveTargets(executor, workspaceId, itemId, extractSourceReferences(item.source)),
    current: await currentTargets(executor, workspaceId, itemId),
    published: parsed.success
      ? { revision: parsed.data.publishedRevision, generation: parsed.data.publishedGeneration, inputsHash: parsed.data.inputsHash, at: parsed.data.publishedAt }
      : null,
  };
}

function isCurrent(captured: Capture): boolean {
  const { published } = captured;
  if (published === null) return false;
  const changes = planLinkChanges(captured.current, captured.desired);
  return (
    published.generation >= LINK_GENERATION &&
    published.revision >= captured.sourceRevision &&
    published.inputsHash === captured.hash &&
    (captured.latestTouch === null || captured.latestTouch <= published.at) &&
    changes.insert.length === 0 &&
    changes.remove.length === 0
  );
}

function linkTraceId(spanTraceId: string): string {
  return resolveTraceId(undefined, spanTraceId) ?? randomBytes(16).toString('hex');
}

interface Result {
  readonly outcome: LinkOutcome;
  readonly extracted: number;
  readonly removed: number;
}

function publish(db: Database, workspaceId: string, itemId: string, first: Capture, traceId: string): Promise<Result> {
  return inTransaction(db, async (tx) => {
    await tx
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.workspaceId, workspaceId), eq(items.id, itemId)))
      .for('no key update');
    await tx.insert(projectionState).values({ workspaceId, itemId, projection: PROJECTION }).onConflictDoNothing();
    const stateKey = and(eq(projectionState.workspaceId, workspaceId), eq(projectionState.itemId, itemId), eq(projectionState.projection, PROJECTION));
    await tx.select({ itemId: projectionState.itemId }).from(projectionState).where(stateKey).for('update');

    const again = await capture(tx, workspaceId, itemId);
    if (again === null || again.sourceRevision !== first.sourceRevision || again.hash !== first.hash) return { outcome: 'discarded', extracted: 0, removed: 0 };

    const changes = planLinkChanges(again.current, again.desired);
    if (changes.remove.length > 0) {
      await tx
        .delete(links)
        .where(
          and(
            eq(links.workspaceId, workspaceId),
            eq(links.fromItemId, itemId),
            eq(links.kind, 'mentions'),
            eq(links.category, 'extracted'),
            inArray(links.toItemId, [...changes.remove]),
          ),
        );
    }
    if (changes.insert.length > 0) {
      await tx
        .insert(links)
        .values(
          changes.insert.map((toItemId) => ({
            workspaceId,
            fromItemId: itemId,
            toItemId,
            kind: 'mentions' as const,
            category: 'extracted' as const,
            transformVersion: LINK_TRANSFORM_VERSION,
            traceId,
            sourceRevision: again.sourceRevision,
          })),
        )
        .onConflictDoNothing();
    }
    await tx
      .update(projectionState)
      .set({
        publishedRevision: again.sourceRevision,
        publishedGeneration: LINK_GENERATION,
        inputsHash: again.hash,
        publishedAt: sql`greatest(now(), ${again.latestTouch}::timestamptz)`,
        desiredGeneration: sql`greatest(${projectionState.desiredGeneration}, ${LINK_GENERATION})`,
        updatedAt: sql`now()`,
      })
      .where(stateKey);
    const outcome = changes.insert.length + changes.remove.length > 0 ? 'published' : 'unchanged';
    if (outcome === 'published') await notifyLinksChanged(tx, workspaceId, itemId);
    return { outcome, extracted: again.desired.length, removed: changes.remove.length };
  });
}

export function extractLinks(db: Database, workspaceId: string, itemId: string): Promise<LinkOutcome> {
  return withSpan(SPAN_NAMES.linkExtract, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    const first = await capture(db, workspaceId, itemId);
    const result: Result =
      first === null
        ? { outcome: 'discarded', extracted: 0, removed: 0 }
        : isCurrent(first)
          ? { outcome: 'unchanged', extracted: first.desired.length, removed: 0 }
          : await publish(db, workspaceId, itemId, first, linkTraceId(span.spanContext().traceId));
    span.setAttribute(ATTRIBUTES.linkOutcome, result.outcome);
    span.setAttribute(ATTRIBUTES.linkExtractedCount, result.extracted);
    span.setAttribute(ATTRIBUTES.linkRemovedCount, result.removed);
    return result.outcome;
  });
}

const ItemIds = z.array(z.object({ id: z.uuid() }));

export async function staleLinkItems(db: Database, workspaceId: string, options: { readonly after?: string; readonly limit?: number } = {}): Promise<string[]> {
  const limit = options.limit ?? LINK_SWEEP_BATCH_SIZE;
  const after = options.after ?? null;
  const result = await db.execute(sql`
    select i.id
    from items i
    left join tasks t on t.workspace_id = i.workspace_id and t.item_id = i.id
    left join docs d on d.workspace_id = i.workspace_id and d.item_id = i.id
    left join projection_state ps on ps.workspace_id = i.workspace_id and ps.item_id = i.id and ps.projection = 'links'
    where i.workspace_id = ${workspaceId}
      and i.type in ('task', 'doc')
      and i.deleted_at is null
      and i.archived_at is null
      and (${after}::uuid is null or i.id > ${after}::uuid)
      and (
        ps.item_id is null
        or ps.published_generation is null
        or ps.published_generation < ${LINK_GENERATION}
        or ps.published_revision < case when i.type = 'task' then i.revision else d.projection_revision end
        or (i.type = 'doc' and i.updated_at > ps.published_at)
        or exists (
          select 1 from comments c
          where c.workspace_id = i.workspace_id and c.item_id = i.id
            and greatest(c.created_at, c.edited_at, c.deleted_at) > ps.published_at
        )
        or (
          (
            position('[[' in coalesce(t.description_md, d.projection_md, '')) > 0
            or exists (
              select 1 from comments c
              where c.workspace_id = i.workspace_id and c.item_id = i.id and c.deleted_at is null and position('[[' in c.body_md) > 0
            )
          )
          and exists (
            select 1 from items n
            where n.workspace_id = i.workspace_id and n.type = 'doc' and n.deleted_at is null and n.created_at > ps.published_at
          )
        )
      )
    order by i.id
    limit ${limit}
  `);
  return ItemIds.parse(result.rows).map((row) => row.id);
}

const ErrorCode = z
  .object({ code: z.string() })
  .transform((error) => error.code)
  .catch('unknown');

function errorCodeOf(error: unknown): string {
  return ErrorCode.parse(error);
}

export interface LinkSweepOptions {
  readonly log: JobLog;
}

export interface LinkSweepResult {
  readonly stale: number;
  readonly outcomes: readonly LinkOutcome[];
}

export function linkWorkspace(db: Database, workspaceId: string, options: LinkSweepOptions): Promise<LinkSweepResult> {
  return withSpan(SPAN_NAMES.linkSweep, { workspace_id: workspaceId, session_id: NO_SESSION, feature: FEATURES.brain }, async (span) => {
    const outcomes: LinkOutcome[] = [];
    let stale = 0;
    let failed = 0;
    let after: string | undefined;
    while (stale < LINK_SWEEP_MAX_ITEMS) {
      const batch = await staleLinkItems(db, workspaceId, { limit: Math.min(LINK_SWEEP_BATCH_SIZE, LINK_SWEEP_MAX_ITEMS - stale), ...(after === undefined ? {} : { after }) });
      if (batch.length === 0) break;
      stale += batch.length;
      for (const itemId of batch) {
        try {
          outcomes.push(await extractLinks(db, workspaceId, itemId));
        } catch (error) {
          failed += 1;
          options.log.warn({ job_queue: LINK.name, error_code: errorCodeOf(error) }, 'link extraction failed');
        }
      }
      after = batch.at(-1);
    }
    span.setAttribute(ATTRIBUTES.linkStaleCount, stale);
    if (failed > 0) throw new LinkExtractionError();
    return { stale, outcomes };
  });
}
