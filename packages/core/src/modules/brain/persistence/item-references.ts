import {
  DocLocation,
  LinkId,
  ItemReferencesOutput,
  notFound,
  ReferencedItem,
  StatusGroup,
  type ExecutionContextInput,
  type ItemReferencesInput,
  type LinkOtherKind,
  type WorkspaceId,
} from '@physalis/contracts';
import { docs, items, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { DomainFailure, parseContext, type ReadScope } from '../../../shared/domain/index.ts';
import {
  assertActorInWorkspace,
  docInScope,
  FEATURES,
  inTransaction,
  readReaderScope,
  readTokenScope,
  spanAttributes,
  taskInScope,
  type Transaction,
} from '../../../shared/persistence/index.ts';
import {
  normalizeItemReferencesInput,
  originsOf,
  parseReferenceCenter,
  referencesAfter,
  referencesPage,
  type NormalizedItemReferences,
  type ReferenceCenter,
  type ReferenceCenterKind,
  type SortableReference,
} from '../domain/item-references.ts';

const PageRow = z.object({
  other_id: z.uuid(),
  type: z.enum(['task', 'doc']),
  ref: z.string(),
  title: z.string(),
  updated_at: z.string(),
  linked: z.boolean(),
  mentions: z.boolean(),
  mentioned_by: z.boolean(),
  link_id: LinkId.nullable(),
  list_id: z.uuid().nullable(),
  status_id: z.uuid().nullable(),
  status_group: StatusGroup.nullable(),
  doc_space_id: z.uuid().nullable(),
  doc_folder_id: z.uuid().nullable(),
  doc_list_id: z.uuid().nullable(),
});
type PageRow = z.infer<typeof PageRow>;

const Result = z.object({ total: z.int(), page: z.array(PageRow) });

function itemOf(row: PageRow): ReferencedItem {
  if (row.type === 'task') {
    return ReferencedItem.parse({ kind: 'task', id: row.other_id, ref: row.ref, title: row.title, listId: row.list_id, statusId: row.status_id, statusGroup: row.status_group });
  }
  const location =
    row.doc_space_id !== null
      ? { kind: 'space', id: row.doc_space_id }
      : row.doc_folder_id !== null
        ? { kind: 'folder', id: row.doc_folder_id }
        : { kind: 'list', id: row.doc_list_id };
  return ReferencedItem.parse({ kind: 'doc', id: row.other_id, ref: row.ref, title: row.title, location: DocLocation.parse(location) });
}

function sortableOf(row: PageRow): SortableReference {
  return {
    reference: { item: itemOf(row), origins: originsOf({ linked: row.linked, mentions: row.mentions, mentionedBy: row.mentioned_by }), linkId: row.link_id },
    updatedAt: row.updated_at,
  };
}

const CenterRow = z.object({ id: z.uuid(), type: z.enum(['task', 'doc']) });

async function findCenter(tx: Transaction, workspaceId: WorkspaceId, center: ReferenceCenter, scope: ReadScope | null): Promise<{ readonly id: string; readonly type: LinkOtherKind }> {
  const [row] = await tx
    .select({ id: items.id, type: items.type })
    .from(items)
    .leftJoin(tasks, and(eq(tasks.workspaceId, items.workspaceId), eq(tasks.itemId, items.id)))
    .leftJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
    .where(
      and(
        eq(items.workspaceId, workspaceId),
        center.by === 'id' ? eq(items.id, center.value) : eq(items.ref, center.value),
        inArray(items.type, [...center.kinds]),
        isNull(items.deletedAt),
        isNull(items.archivedAt),
        or(and(eq(items.type, 'task'), isNotNull(tasks.itemId), taskInScope(workspaceId, scope)), and(eq(items.type, 'doc'), isNotNull(docs.itemId), docInScope(workspaceId, scope))),
      ),
    );
  if (row === undefined) throw new DomainFailure(notFound(center.resource));
  return CenterRow.parse(row);
}

function afterCondition(after: ReturnType<typeof referencesAfter>): SQL {
  if (after === null) return sql`true`;
  const linked = after.l ? 1 : 0;
  return sql`(v.linked::int < ${linked} or (v.linked::int = ${linked} and (v.updated_raw < ${after.u}::timestamptz or (v.updated_raw = ${after.u}::timestamptz and v.other_id > ${after.id}::uuid))))`;
}

async function readReferences(
  tx: Transaction,
  workspaceId: WorkspaceId,
  center: { readonly id: string; readonly type: LinkOtherKind },
  scope: ReadScope,
  request: NormalizedItemReferences,
): Promise<ItemReferencesOutput> {
  const after = referencesAfter(request, center.id);
  const c = sql`${center.id}::uuid`;
  const ws = sql`${workspaceId}::uuid`;
  const result = await tx.execute(sql`
    with e as materialized (
      select l.to_item_id as other_id, 'mentions'::text as origin, null::uuid as link_id
      from links l
      where l.workspace_id = ${ws} and l.from_item_id = ${c} and l.kind = 'mentions' and l.category in ('extracted', 'inferred')
      union all
      select l.from_item_id as other_id, 'mentioned_by'::text as origin, null::uuid as link_id
      from links l
      where l.workspace_id = ${ws} and l.to_item_id = ${c} and l.kind = 'mentions' and l.category in ('extracted', 'inferred')
      union all
      select x.id as other_id, 'linked'::text as origin, l.id as link_id
      from links l
      join items x on x.workspace_id = l.workspace_id and x.id = case when l.from_item_id = ${c} then l.to_item_id else l.from_item_id end
      where l.workspace_id = ${ws} and l.category = 'manual' and l.kind = 'related'
        and (l.from_item_id = ${c} or l.to_item_id = ${c}) and x.type::text <> ${center.type}
    ),
    g as (
      select other_id,
        bool_or(origin = 'linked') as linked,
        bool_or(origin = 'mentions') as mentions,
        bool_or(origin = 'mentioned_by') as mentioned_by,
        (array_agg(link_id) filter (where link_id is not null))[1] as link_id
      from e
      where other_id <> ${c}
      group by other_id
    ),
    v as (
      select g.other_id, g.linked, g.mentions, g.mentioned_by, g.link_id,
        o.type::text as type, o.ref, o.title, o.updated_at as updated_raw,
        to_char(o.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at,
        tasks.list_id, tasks.status_id, statuses."group"::text as status_group,
        docs.space_id as doc_space_id, docs.folder_id as doc_folder_id, docs.list_id as doc_list_id
      from g
      join items o on o.workspace_id = ${ws} and o.id = g.other_id
      left join tasks on tasks.workspace_id = o.workspace_id and tasks.item_id = o.id
      left join statuses on statuses.workspace_id = tasks.workspace_id and statuses.id = tasks.status_id
      left join docs on docs.workspace_id = o.workspace_id and docs.item_id = o.id
      where o.deleted_at is null and o.archived_at is null
        and (${request.kind}::text is null or o.type::text = ${request.kind}::text)
        and (
          (${and(sql`o.type = 'task' and tasks.item_id is not null and statuses.id is not null`, taskInScope(workspaceId, scope))})
          or (${and(sql`o.type = 'doc' and docs.item_id is not null`, docInScope(workspaceId, scope))})
        )
    )
    select
      (select count(*)::int from v) as total,
      coalesce((
        select json_agg(p order by p.linked desc, p.updated_raw desc, p.other_id)
        from (
          select * from v
          where ${afterCondition(after)}
          order by v.linked desc, v.updated_raw desc, v.other_id
          limit ${request.limit + 1}
        ) p
      ), '[]'::json) as page
  `);
  const parsed = Result.parse(result.rows[0]);
  return ItemReferencesOutput.parse(referencesPage(parsed.page.map(sortableOf), request, center.id, parsed.total));
}

export function readItemReferences(
  tx: Transaction,
  workspaceId: WorkspaceId,
  center: { readonly id: string; readonly type: LinkOtherKind },
  scope: ReadScope,
  limit: number,
): Promise<ItemReferencesOutput> {
  return readReferences(tx, workspaceId, center, scope, normalizeItemReferencesInput({ limit }));
}

function listReferences(
  db: Database,
  context: ExecutionContextInput,
  locator: string,
  input: ItemReferencesInput,
  accepts: ReferenceCenterKind,
  kind?: LinkOtherKind,
): Promise<ItemReferencesOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.taskLinksList, spanAttributes(ctx, FEATURES.links), async () => {
    const center = parseReferenceCenter(locator, accepts);
    const normalized = normalizeItemReferencesInput(input);
    const request: NormalizedItemReferences = kind === undefined ? normalized : { ...normalized, kind };
    return inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const found = await findCenter(tx, ctx.workspaceId, center, await readTokenScope(tx, ctx));
      return readReferences(tx, ctx.workspaceId, found, await readReaderScope(tx, ctx), request);
    });
  });
}

export function listItemReferences(db: Database, context: ExecutionContextInput, locator: string, input: ItemReferencesInput): Promise<ItemReferencesOutput> {
  return listReferences(db, context, locator, input, 'any');
}

export function listTaskDocs(db: Database, context: ExecutionContextInput, task: string, input: Omit<ItemReferencesInput, 'kind'>): Promise<ItemReferencesOutput> {
  return listReferences(db, context, task, input, 'task', 'doc');
}

export function listDocReferences(db: Database, context: ExecutionContextInput, doc: string, input: ItemReferencesInput): Promise<ItemReferencesOutput> {
  return listReferences(db, context, doc, input, 'doc');
}
