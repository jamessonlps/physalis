import {
  CreateViewResponse,
  DeleteViewResponse,
  forbidden,
  conflict,
  ListViewsOutput,
  notFound,
  ORIGIN_VIEW_NAMES_BY_LOCALE,
  SaveOriginViewResponse,
  UpdateViewResponse,
  validation,
  View,
  ViewKind,
  ViewOptions,
  VIEWS_PER_LIST_MAX,
  type ExecutionContextInput,
  type FieldType,
  type CreateViewInput,
  type ListId,
  type SaveOriginViewInput,
  type UpdateViewInput,
  type WorkspaceId,
} from '@physalis/contracts';
import { fieldDefs, lists, tags, views, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import type { CreateViewResult, DeleteViewResult, SaveOriginViewResult, UpdateViewResult } from '../domain/results.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  CREATE_VIEW_OPERATION,
  DELETE_VIEW_OPERATION,
  normalizeCreateViewInput,
  normalizeDeleteViewInput,
  normalizeListViewsInput,
  normalizeSaveOriginViewInput,
  normalizeUpdateViewInput,
  pruneFieldFromOptions,
  pruneTagFromOptions,
  referenceIssues,
  SAVE_ORIGIN_VIEW_OPERATION,
  UPDATE_VIEW_OPERATION,
  viewReferences,
} from '../domain/views.ts';
import { assertActorInWorkspace } from '../../../shared/persistence/index.ts';
import { assertListExists } from './access.ts';
import { personWrite } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { inTransaction, type Transaction } from '../../../shared/persistence/index.ts';
import { writerLocale } from '../../../shared/persistence/index.ts';

const VIEW_COLUMNS = {
  id: views.id,
  kind: views.kind,
  name: views.name,
  builtIn: views.builtIn,
  options: views.options,
  revision: views.revision,
} as const;

const ViewRow = z.object({ id: z.string(), kind: ViewKind, name: z.string(), builtIn: z.boolean(), options: z.unknown(), revision: z.number() });
type ViewRow = z.infer<typeof ViewRow>;

function toView(row: ViewRow): View {
  return View.parse({ ...row, options: ViewOptions.parse(row.options) });
}

function onlyView(rows: readonly unknown[]): View {
  const [row] = z.tuple([ViewRow]).parse(rows);
  return toView(row);
}

async function lockList(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  const [row] = await tx
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.workspaceId, workspaceId), eq(lists.id, listId), isNull(lists.archivedAt)))
    .for('no key update');
  if (row === undefined) throw new DomainFailure(notFound('list'));
}

async function assertRoomForAnotherView(tx: Transaction, workspaceId: WorkspaceId, listId: ListId): Promise<void> {
  const rows = await tx
    .select({ id: views.id })
    .from(views)
    .where(and(eq(views.workspaceId, workspaceId), eq(views.listId, listId)))
    .limit(VIEWS_PER_LIST_MAX);
  if (rows.length >= VIEWS_PER_LIST_MAX) throw new DomainFailure(validation([{ path: ['kind'], code: 'too_many_views' }]));
}

async function lockReferences(tx: Transaction, workspaceId: WorkspaceId, options: ViewOptions): Promise<void> {
  const refs = viewReferences(options);
  const tagRows =
    refs.tagIds.length === 0
      ? []
      : await tx
          .select({ id: tags.id })
          .from(tags)
          .where(and(eq(tags.workspaceId, workspaceId), inArray(tags.id, [...refs.tagIds])))
          .orderBy(asc(tags.id))
          .for('key share');
  const fieldRows =
    refs.fieldIds.length === 0
      ? []
      : await tx
          .select({ id: fieldDefs.id, type: fieldDefs.type })
          .from(fieldDefs)
          .where(and(eq(fieldDefs.workspaceId, workspaceId), inArray(fieldDefs.id, [...refs.fieldIds])))
          .orderBy(asc(fieldDefs.id))
          .for('key share');
  const fieldTypes = new Map<string, FieldType>(fieldRows.map((row) => [row.id, row.type]));
  const issues = referenceIssues(options, new Set(tagRows.map((row) => row.id)), fieldTypes);
  if (issues.length > 0) throw new DomainFailure(validation(issues));
}

async function findView(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, viewId: string, lock: boolean): Promise<View> {
  const query = tx
    .select(VIEW_COLUMNS)
    .from(views)
    .where(and(eq(views.workspaceId, workspaceId), eq(views.listId, listId), eq(views.id, viewId)));
  const [row] = lock ? await query.for('no key update') : await query;
  if (row === undefined) throw new DomainFailure(notFound('view'));
  return toView(row);
}

async function findOrigin(tx: Transaction, workspaceId: WorkspaceId, listId: ListId, kind: ViewKind, lock: boolean): Promise<View | null> {
  const query = tx
    .select(VIEW_COLUMNS)
    .from(views)
    .where(and(eq(views.workspaceId, workspaceId), eq(views.listId, listId), eq(views.kind, kind), eq(views.builtIn, true)));
  const [row] = lock ? await query.for('no key update') : await query;
  return row === undefined ? null : toView(row);
}

function sameOptions(a: ViewOptions, b: ViewOptions): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function writeView(tx: Transaction, workspaceId: WorkspaceId, current: View, name: string | null, options: ViewOptions | null): Promise<View> {
  const nextName = name ?? current.name;
  const nextOptions = options ?? current.options;
  if (nextName === current.name && sameOptions(nextOptions, current.options)) return current;
  const rows = await tx
    .update(views)
    .set({ name: nextName, options: nextOptions, revision: sql`${views.revision} + 1`, updatedAt: sql`now()` })
    .where(and(eq(views.workspaceId, workspaceId), eq(views.id, current.id)))
    .returning(VIEW_COLUMNS);
  return onlyView(rows);
}

async function insertView(
  tx: Transaction,
  workspaceId: WorkspaceId,
  listId: ListId,
  kind: ViewKind,
  name: string,
  builtIn: boolean,
  options: ViewOptions,
): Promise<View> {
  return onlyView(await tx.insert(views).values({ workspaceId, listId, kind, name, builtIn, options }).returning(VIEW_COLUMNS));
}

export async function listViews(db: Database, context: ExecutionContextInput, listId: string): Promise<ListViewsOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.viewList, spanAttributes(ctx, FEATURES.views), async () => {
    const request = normalizeListViewsInput(listId);
    return inTransaction(db, async (tx) => {
      if ((await assertActorInWorkspace(tx, ctx)) === 'agent') throw new DomainFailure(forbidden());
      await assertListExists(tx, ctx.workspaceId, request.listId);
      const rows = await tx
        .select(VIEW_COLUMNS)
        .from(views)
        .where(and(eq(views.workspaceId, ctx.workspaceId), eq(views.listId, request.listId)))
        .orderBy(
          desc(views.builtIn),
          asc(sql`case when ${views.builtIn} and ${views.kind} = 'board' then 1 else 0 end`),
          asc(views.createdAt),
          asc(views.id),
        );
      return ListViewsOutput.parse({ items: rows.map(toView) });
    });
  });
}

export function createViewOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: CreateViewInput,
  idempotencyKey: string,
): Promise<CreateViewResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.viewCreate,
      operation: CREATE_VIEW_OPERATION,
      normalize: () => normalizeCreateViewInput(listId, input),
      responseSchema: CreateViewResponse,
      run: async (tx, ctx, request) => {
        await lockList(tx, ctx.workspaceId, request.listId);
        await assertRoomForAnotherView(tx, ctx.workspaceId, request.listId);
        await lockReferences(tx, ctx.workspaceId, request.options);
        return insertView(tx, ctx.workspaceId, request.listId, request.kind, request.name, false, request.options);
      },
    },
    FEATURES.views,
  );
}

export function updateViewOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  viewId: string,
  input: UpdateViewInput,
  idempotencyKey: string,
): Promise<UpdateViewResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.viewUpdate,
      operation: UPDATE_VIEW_OPERATION,
      normalize: () => normalizeUpdateViewInput(listId, viewId, input),
      responseSchema: UpdateViewResponse,
      run: async (tx, ctx, request) => {
        await lockList(tx, ctx.workspaceId, request.listId);
        const found = await findView(tx, ctx.workspaceId, request.listId, request.viewId, false);
        if (found.builtIn && request.name !== null) throw new DomainFailure(validation([{ path: ['viewId'], code: 'built_in_view' }]));
        if (request.options !== null) await lockReferences(tx, ctx.workspaceId, request.options);
        const current = await findView(tx, ctx.workspaceId, request.listId, request.viewId, true);
        if (current.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
        return writeView(tx, ctx.workspaceId, current, request.name, request.options);
      },
    },
    FEATURES.views,
  );
}

export function deleteViewOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  viewId: string,
  idempotencyKey: string,
): Promise<DeleteViewResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.viewDelete,
      operation: DELETE_VIEW_OPERATION,
      normalize: () => normalizeDeleteViewInput(listId, viewId),
      responseSchema: DeleteViewResponse,
      run: async (tx, ctx, request) => {
        await lockList(tx, ctx.workspaceId, request.listId);
        const found = await findView(tx, ctx.workspaceId, request.listId, request.viewId, true);
        if (found.builtIn) throw new DomainFailure(validation([{ path: ['viewId'], code: 'built_in_view' }]));
        await tx.delete(views).where(and(eq(views.workspaceId, ctx.workspaceId), eq(views.id, found.id)));
        return DeleteViewResponse.parse({ id: found.id });
      },
    },
    FEATURES.views,
  );
}

export function saveOriginViewOutcome(
  db: Database,
  context: ExecutionContextInput,
  listId: string,
  input: SaveOriginViewInput,
  idempotencyKey: string,
): Promise<SaveOriginViewResult> {
  return personWrite(
    db,
    context,
    idempotencyKey,
    {
      span: SPAN_NAMES.viewSaveOrigin,
      operation: SAVE_ORIGIN_VIEW_OPERATION,
      normalize: () => normalizeSaveOriginViewInput(listId, input),
      responseSchema: SaveOriginViewResponse,
      run: async (tx, ctx, request) => {
        await lockList(tx, ctx.workspaceId, request.listId);
        const existing = await findOrigin(tx, ctx.workspaceId, request.listId, request.kind, false);
        if (request.expectedRevision === null) {
          if (existing !== null) throw new DomainFailure(conflict('revision'));
          await assertRoomForAnotherView(tx, ctx.workspaceId, request.listId);
          await lockReferences(tx, ctx.workspaceId, request.options);
          const names = ORIGIN_VIEW_NAMES_BY_LOCALE[await writerLocale(tx, ctx)];
          return insertView(tx, ctx.workspaceId, request.listId, request.kind, names[request.kind], true, request.options);
        }
        if (existing === null || existing.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
        await lockReferences(tx, ctx.workspaceId, request.options);
        const current = await findOrigin(tx, ctx.workspaceId, request.listId, request.kind, true);
        if (current?.revision !== request.expectedRevision) throw new DomainFailure(conflict('revision'));
        return writeView(tx, ctx.workspaceId, current, null, request.options);
      },
    },
    FEATURES.views,
  );
}

export async function pruneTagFromViews(tx: Transaction, workspaceId: WorkspaceId, tagId: string): Promise<void> {
  const citing = sql`${views.options} @> ${JSON.stringify({ tagIds: [tagId] })}::jsonb`;
  await pruneViews(tx, workspaceId, citing, (options) => pruneTagFromOptions(options, tagId));
}

export async function pruneFieldFromViews(tx: Transaction, workspaceId: WorkspaceId, fieldId: string): Promise<void> {
  const ref = `field:${fieldId}`;
  const citing = sql`(${views.options} @> ${JSON.stringify({ columns: [ref] })}::jsonb or ${views.options} @> ${JSON.stringify({ cardFieldIds: [fieldId] })}::jsonb or ${views.options} @> ${JSON.stringify({ groupBy: ref })}::jsonb)`;
  await pruneViews(tx, workspaceId, citing, (options) => pruneFieldFromOptions(options, fieldId));
}

async function pruneViews(
  tx: Transaction,
  workspaceId: WorkspaceId,
  citing: ReturnType<typeof sql>,
  prune: (options: ViewOptions) => ViewOptions,
): Promise<void> {
  const rows = await tx
    .select({ id: views.id, options: views.options })
    .from(views)
    .where(and(eq(views.workspaceId, workspaceId), citing))
    .orderBy(asc(views.id))
    .for('no key update');
  for (const row of rows) {
    await tx
      .update(views)
      .set({ options: prune(ViewOptions.parse(row.options)), revision: sql`${views.revision} + 1`, updatedAt: sql`now()` })
      .where(and(eq(views.workspaceId, workspaceId), eq(views.id, row.id)));
  }
}
