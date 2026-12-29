import {
  CHAT_LIST_TASKS_MAX,
  ChatContextOptionsInput,
  ChatProposalFile,
  ChatContextOptionsOutput,
  type ChatContextItem,
  type ChatContextKind,
  type ChatSource,
  type ExecutionContext,
  type ExecutionContextInput,
  type ExpandContextOutput,
  type WorkspaceId,
} from '@physalis/contracts';
import type { Database } from '@physalis/db';
import { ATTRIBUTES, SPAN_NAMES, withSpan, type SpanName } from '@physalis/telemetry';
import type { Span } from '@opentelemetry/api';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { ChatListTasksInput, ChatSourceOptions } from '../domain/chat.ts';
import { CHAT_REFERENCES_MAX, docSource, fileSource, listSource, placePath, taskSource, type ReferenceLine, type SourceDetail } from '../domain/chat-sources.ts';
import { parseContext, WHOLE_WORKSPACE } from '../../../shared/domain/index.ts';
import type { ContextCandidate, ContextScope } from '../../brain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import { parseOrFail } from '../../../shared/domain/index.ts';
import { assertUserActor } from '../../../shared/persistence/index.ts';
import type { Executor } from '../../brain/index.ts';
import { anyWordQuery, expandContext, readItemReferences } from '../../brain/index.ts';
import { listTasks } from '../../tasks/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { folderPathArchived, folderPathNames, inTransaction, writerLocale, type Transaction } from '../../../shared/persistence/index.ts';
import { PATH_SEPARATOR } from '../../hierarchy/index.ts';

export interface SourceReadOptions {
  readonly hideLocalOnly: boolean;
  readonly query: string | null;
  readonly detail: SourceDetail;
  readonly referencesOf?: (itemId: string, kind: 'task' | 'doc') => Promise<readonly ReferenceLine[]>;
}

export type SourceTarget = { readonly kind: ChatContextKind; readonly id: string } | { readonly ref: string };

const uuidArray = (ids: readonly string[]): SQL => sql`string_to_array(${ids.join(',')}, ',')::uuid[]`;
const textArray = (values: readonly string[]): SQL => sql`string_to_array(${values.join(',')}, ',')`;

function itemMatch(ids: readonly string[], refs: readonly string[]): SQL {
  return sql`(i.id = any(${uuidArray(ids.length === 0 ? ['00000000-0000-0000-0000-000000000000'] : ids)}) or i.ref = any(${textArray(refs.length === 0 ? [''] : refs)}))`;
}

const Attachment = z.object({ ref: z.string(), name: z.string() });

const ATTACHMENTS_OF = (owner: SQL) => sql`
  coalesce((
    select json_agg(json_build_object('ref', fi.ref, 'name', fi.title) order by a.created_at, a.id)
    from attachments a
    join files f on f.workspace_id = a.workspace_id and f.item_id = a.file_item_id and f.state = 'available'
    join items fi on fi.workspace_id = f.workspace_id and fi.id = f.item_id and fi.deleted_at is null
    where a.workspace_id = i.workspace_id and a.owner_item_id = ${owner} and a.deleted_at is null
  ), '[]'::json)`;

const DocAttachmentsRow = z.object({ attachments: z.array(Attachment) });

export async function itemReferenceLines(tx: Transaction, workspaceId: WorkspaceId, itemId: string, kind: 'task' | 'doc', hideLocalOnly: boolean): Promise<ReferenceLine[]> {
  const page = await readItemReferences(tx, workspaceId, { id: itemId, type: kind }, { roots: WHOLE_WORKSPACE, hideLocalOnly }, CHAT_REFERENCES_MAX);
  return page.items.map((reference) => ({ ref: reference.item.ref, title: reference.item.title, origins: reference.origins }));
}

export async function docAttachmentLines(executor: Executor, workspaceId: string, docId: string): Promise<z.infer<typeof Attachment>[]> {
  const result = await executor.execute(sql`
    select ${ATTACHMENTS_OF(sql`i.id`)} as "attachments" from items i where i.workspace_id = ${workspaceId} and i.id = ${docId}`);
  return DocAttachmentsRow.parse(result.rows[0]).attachments;
}

const TaskRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  revision: z.int(),
  description: z.string(),
  statusName: z.string(),
  statusGroup: z.enum(['not_started', 'active', 'closed']),
  priority: z.enum(['urgent', 'high', 'normal']).nullable(),
  assigneeName: z.string().nullable(),
  dueDate: z.string().nullable(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  folderNames: z.array(z.string()),
  listName: z.string(),
  localOnly: z.boolean(),
  attachments: z.array(Attachment),
});

async function taskSources(executor: Executor, workspaceId: string, ids: readonly string[], refs: readonly string[], options: SourceReadOptions): Promise<ChatSource[]> {
  if (ids.length === 0 && refs.length === 0) return [];
  const result = await executor.execute(sql`
    select i.id, i.ref, i.title, i.revision, t.description_md as "description", st.name as "statusName", st."group" as "statusGroup",
      t.priority, ac.name as "assigneeName", t.due_date::text as "dueDate", s.id as "spaceId", s.name as "spaceName",
      ${folderPathNames(sql`f.path_ids`)} as "folderNames", l.name as "listName", s.ai_policy = 'local_only' as "localOnly", ${ATTACHMENTS_OF(sql`i.id`)} as "attachments"
    from items i
    join tasks t on t.workspace_id = i.workspace_id and t.item_id = i.id
    join statuses st on st.workspace_id = t.workspace_id and st.id = t.status_id
    join lists l on l.workspace_id = t.workspace_id and l.id = t.list_id
    left join folders f on f.workspace_id = l.workspace_id and f.id = l.folder_id
    join spaces s on s.workspace_id = l.workspace_id and s.id = l.space_id
    left join actors ac on ac.workspace_id = t.workspace_id and ac.id = t.assignee_actor_id
    where i.workspace_id = ${workspaceId} and i.type = 'task' and i.deleted_at is null and i.archived_at is null and ${itemMatch(ids, refs)}`);
  const sources: ChatSource[] = [];
  for (const raw of result.rows) {
    const row = TaskRow.parse(raw);
    const references = options.referencesOf === undefined ? [] : await options.referencesOf(row.id, 'task');
    sources.push(taskSource({ ...row, path: placePath([row.spaceName, ...row.folderNames, row.listName]), references }, options.detail));
  }
  return sources;
}

const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  revision: z.int(),
  projection: z.string(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  folderNames: z.array(z.string()),
  listName: z.string().nullable(),
  localOnly: z.boolean(),
  attachments: z.array(Attachment),
});

async function docSources(executor: Executor, workspaceId: string, ids: readonly string[], refs: readonly string[], options: SourceReadOptions): Promise<ChatSource[]> {
  if (ids.length === 0 && refs.length === 0) return [];
  const result = await executor.execute(sql`
    select i.id, i.ref, i.title, i.revision, d.projection_md as "projection", s.id as "spaceId", s.name as "spaceName",
      ${folderPathNames(sql`coalesce(f.path_ids, lf.path_ids)`)} as "folderNames", l.name as "listName", s.ai_policy = 'local_only' as "localOnly",
      ${ATTACHMENTS_OF(sql`i.id`)} as "attachments"
    from items i
    join docs d on d.workspace_id = i.workspace_id and d.item_id = i.id
    left join folders f on f.workspace_id = d.workspace_id and f.id = d.folder_id
    left join lists l on l.workspace_id = d.workspace_id and l.id = d.list_id
    left join folders lf on lf.workspace_id = l.workspace_id and lf.id = l.folder_id
    join spaces s on s.workspace_id = i.workspace_id and s.id = coalesce(d.space_id, f.space_id, l.space_id)
    where i.workspace_id = ${workspaceId} and i.type = 'doc' and i.deleted_at is null and i.archived_at is null and ${itemMatch(ids, refs)}`);
  const sources: ChatSource[] = [];
  for (const raw of result.rows) {
    const row = DocRow.parse(raw);
    const references = options.referencesOf === undefined ? [] : await options.referencesOf(row.id, 'doc');
    sources.push(docSource({ ...row, path: placePath([row.spaceName, ...row.folderNames, row.listName]), references }, options.detail));
  }
  return sources;
}

const FileRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  revision: z.int(),
  mimeType: z.string(),
  ownerRef: z.string().nullable(),
  localOnly: z.boolean(),
  spaceIds: z.array(z.uuid()),
});

const ChunkRow = z.object({ itemId: z.uuid(), ordinal: z.int(), text: z.string(), revision: z.int(), extraction: z.string().nullable(), rank: z.number() });

async function fileSources(
  executor: Executor,
  ctx: Pick<ExecutionContext, 'workspaceId' | 'actorId'>,
  ids: readonly string[],
  refs: readonly string[],
  options: SourceReadOptions,
): Promise<ChatSource[]> {
  if (ids.length === 0 && refs.length === 0) return [];
  const { workspaceId, actorId } = ctx;
  const readable = sql`((o.type in ('task', 'doc') and o.archived_at is null) or (o.type = 'chat' and o.author_actor_id = ${actorId}))`;
  const result = await executor.execute(sql`
    select i.id, i.ref, i.title, i.revision, fl.mime_type as "mimeType", owners."ownerRef", owners."localOnly", owners."spaceIds"
    from files fl
    join items i on i.workspace_id = fl.workspace_id and i.id = fl.item_id
    cross join lateral (
      select count(*) filter (where ${readable})::int as "readable",
        (array_agg(o.ref order by a.created_at, a.id) filter (where ${readable} and o.type <> 'chat'))[1] as "ownerRef",
        coalesce(bool_or(s.ai_policy = 'local_only'), false) as "localOnly",
        coalesce(array_agg(distinct s.id::text) filter (where s.id is not null), '{}') as "spaceIds"
      from attachments a
      join items o on o.workspace_id = a.workspace_id and o.id = a.owner_item_id and o.deleted_at is null
      left join tasks t on t.workspace_id = o.workspace_id and t.item_id = o.id
      left join lists tl on tl.workspace_id = t.workspace_id and tl.id = t.list_id
      left join docs d on d.workspace_id = o.workspace_id and d.item_id = o.id
      left join folders df on df.workspace_id = d.workspace_id and df.id = d.folder_id
      left join lists dl on dl.workspace_id = d.workspace_id and dl.id = d.list_id
      left join spaces s on s.workspace_id = o.workspace_id and s.id = coalesce(tl.space_id, d.space_id, df.space_id, dl.space_id)
      where a.workspace_id = i.workspace_id and a.file_item_id = i.id and a.deleted_at is null
    ) owners
    where fl.workspace_id = ${workspaceId} and fl.state = 'available' and i.deleted_at is null and owners."readable" > 0 and ${itemMatch(ids, refs)}`);
  const rows = result.rows.map((raw) => FileRow.parse(raw));
  if (rows.length === 0) return [];
  const query = options.query ?? '';
  const locale = await writerLocale(executor, ctx);
  const chunks = await executor.execute(sql`
    select c.item_id as "itemId", c.ordinal, c.text, c.source_revision as "revision", c.metadata->>'extraction' as "extraction",
      ts_rank(c.tsv, ${anyWordQuery(query)})::float8 as "rank"
    from chunks c
    where c.workspace_id = ${workspaceId} and c.item_id = any(${uuidArray(rows.map((row) => row.id))})
      and c.generation = (select max(g.generation) from chunks g where g.workspace_id = c.workspace_id and g.item_id = c.item_id)
    order by c.item_id, c.ordinal`);
  const byFile = new Map<string, z.infer<typeof ChunkRow>[]>();
  for (const raw of chunks.rows) {
    const chunk = ChunkRow.parse(raw);
    byFile.set(chunk.itemId, [...(byFile.get(chunk.itemId) ?? []), chunk]);
  }
  return rows.map((row) => fileSource({ ...row, chunks: byFile.get(row.id) ?? [] }, options.detail, locale));
}

const ListRow = z.object({
  id: z.uuid(),
  name: z.string(),
  spaceId: z.uuid(),
  spaceName: z.string(),
  folderNames: z.array(z.string()),
  localOnly: z.boolean(),
  tasks: z.array(z.object({ ref: z.string(), title: z.string(), statusName: z.string(), dueDate: z.string().nullable() })),
});

async function listSources(executor: Executor, workspaceId: string, ids: readonly string[]): Promise<ChatSource[]> {
  if (ids.length === 0) return [];
  const result = await executor.execute(sql`
    select l.id, l.name, s.id as "spaceId", s.name as "spaceName", ${folderPathNames(sql`f.path_ids`)} as "folderNames", s.ai_policy = 'local_only' as "localOnly",
      coalesce((
        select json_agg(json_build_object('ref', o.ref, 'title', o.title, 'statusName', o.status, 'dueDate', o.due) order by o.position, o.id)
        from (
          select ti.ref, ti.title, st.name as status, t.due_date::text as due, t.position, ti.id
          from tasks t
          join items ti on ti.workspace_id = t.workspace_id and ti.id = t.item_id and ti.deleted_at is null and ti.archived_at is null
          join statuses st on st.workspace_id = t.workspace_id and st.id = t.status_id and st."group" <> 'closed'
          where t.workspace_id = l.workspace_id and t.list_id = l.id
          order by t.position, ti.id
          limit ${CHAT_LIST_TASKS_MAX}
        ) o
      ), '[]'::json) as "tasks"
    from lists l
    left join folders f on f.workspace_id = l.workspace_id and f.id = l.folder_id
    join spaces s on s.workspace_id = l.workspace_id and s.id = l.space_id
    where l.workspace_id = ${workspaceId} and l.id = any(${uuidArray(ids)}) and l.archived_at is null and not ${folderPathArchived(sql`f.path_ids`)}`);
  return result.rows.map((raw) => {
    const row = ListRow.parse(raw);
    return listSource({ ...row, path: placePath([row.spaceName, ...row.folderNames]) });
  });
}

function keysOf(source: ChatSource): string[] {
  return [`${source.kind}:${source.id}`, ...(source.ref === null ? [] : [source.ref])];
}

function targetKey(target: SourceTarget): string {
  return 'ref' in target ? target.ref : `${target.kind}:${target.id}`;
}

export async function loadChatSources(
  executor: Executor,
  ctx: Pick<ExecutionContext, 'workspaceId' | 'actorId'>,
  targets: readonly SourceTarget[],
  options: SourceReadOptions,
): Promise<(ChatSource | null)[]> {
  const idsOf = (kind: ChatContextKind) => targets.flatMap((target) => ('ref' in target || target.kind !== kind ? [] : [target.id]));
  const refsOf = (prefix: string) => targets.flatMap((target) => ('ref' in target && target.ref.startsWith(`${prefix}-`) ? [target.ref] : []));
  const found = [
    ...(await taskSources(executor, ctx.workspaceId, idsOf('task'), refsOf('TASK'), options)),
    ...(await docSources(executor, ctx.workspaceId, idsOf('doc'), refsOf('DOC'), options)),
    ...(await fileSources(executor, ctx, idsOf('file'), refsOf('FILE'), options)),
    ...(await listSources(executor, ctx.workspaceId, idsOf('list'))),
  ].filter((source) => !(options.hideLocalOnly && source.localOnly));
  const byKey = new Map(found.flatMap((source) => keysOf(source).map((key) => [key, source] as const)));
  return targets.map((target) => byKey.get(targetKey(target)) ?? null);
}

function present(sources: readonly (ChatSource | null)[]): ChatSource[] {
  return sources.filter((source): source is ChatSource => source !== null);
}

async function personRead<T>(db: Database, context: ExecutionContextInput, name: SpanName, work: (ctx: ExecutionContext, span: Span) => Promise<T>): Promise<T> {
  const ctx = parseContext(context);
  return withSpan(name, spanAttributes(ctx, FEATURES.chat), async (span) => {
    await inTransaction(db, (tx) => assertUserActor(tx, ctx));
    return work(ctx, span);
  });
}

export function readChatSource(db: Database, context: ExecutionContextInput, ref: string, options: ChatSourceOptions & { readonly query: string | null }): Promise<ChatSource | null> {
  return personRead(db, context, SPAN_NAMES.chatSourceRead, (ctx) =>
    inTransaction(db, async (tx) => {
      const [source = null] = await loadChatSources(tx, ctx, [{ ref }], {
        hideLocalOnly: options.hideLocalOnly,
        query: options.query,
        detail: 'full',
        referencesOf: (itemId, kind) => itemReferenceLines(tx, ctx.workspaceId, itemId, kind, options.hideLocalOnly),
      });
      return source;
    }),
  );
}

export function describeChatSources(db: Database, context: ExecutionContextInput, refs: readonly string[], options: ChatSourceOptions): Promise<ChatSource[]> {
  return personRead(db, context, SPAN_NAMES.chatSourcesDescribe, async (ctx, span) => {
    const sources = present(await loadChatSources(db, ctx, refs.map((ref) => ({ ref })), { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' }));
    span.setAttribute(ATTRIBUTES.chatSourceCount, sources.length);
    return sources;
  });
}

export function listChatTasks(db: Database, context: ExecutionContextInput, input: ChatListTasksInput, options: ChatSourceOptions): Promise<ChatSource[] | null> {
  return personRead(db, context, SPAN_NAMES.chatTasksList, async (ctx) => {
    const [list = null] = await loadChatSources(db, ctx, [{ kind: 'list', id: input.listId }], { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' });
    if (list === null) return null;
    const page = await listTasks(db, ctx, { listId: input.listId, ...(input.sort === undefined ? {} : { sort: input.sort }), filters: input.filters ?? {}, limit: CHAT_LIST_TASKS_MAX });
    return present(await loadChatSources(db, ctx, page.items.map((task) => ({ ref: task.ref })), { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' }));
  });
}

export function chatProposalList(db: Database, context: ExecutionContextInput, listId: string): Promise<{ readonly localOnly: boolean } | null> {
  return personRead(db, context, SPAN_NAMES.chatTasksList, async (ctx) => {
    const [list = null] = await loadChatSources(db, ctx, [{ kind: 'list', id: listId }], { hideLocalOnly: false, query: null, detail: 'brief' });
    return list === null ? null : { localOnly: list.localOnly };
  });
}

export function chatProposalFiles(db: Database, context: ExecutionContextInput, refs: readonly string[], options: ChatSourceOptions): Promise<ChatProposalFile[]> {
  return personRead(db, context, SPAN_NAMES.chatSourcesDescribe, async (ctx, span) => {
    const unique = [...new Set(refs)];
    const sources = present(await loadChatSources(db, ctx, unique.map((ref) => ({ ref })), { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' }));
    const files = sources.flatMap((source) => (source.kind === 'file' ? [ChatProposalFile.parse({ fileId: source.id, ref: source.ref, name: source.title })] : []));
    span.setAttribute(ATTRIBUTES.chatSourceCount, files.length);
    return files;
  });
}

const PlaceRow = z.object({ key: z.string(), localOnly: z.boolean() });

export function chatContextScope(db: Database, workspaceId: string, options: ChatSourceOptions): ContextScope {
  return {
    async visible(candidates: readonly ContextCandidate[]): Promise<ReadonlySet<string>> {
      const keyOf = (candidate: ContextCandidate) => (candidate.kind === 'task' ? `list:${candidate.listId}` : `${candidate.location.kind}:${candidate.location.id}`);
      const result = await db.execute(sql`
        select 'list:' || l.id as "key", s.ai_policy = 'local_only' as "localOnly"
        from lists l join spaces s on s.workspace_id = l.workspace_id and s.id = l.space_id
        left join folders lf on lf.workspace_id = l.workspace_id and lf.id = l.folder_id
        where l.workspace_id = ${workspaceId} and l.archived_at is null and not ${folderPathArchived(sql`lf.path_ids`)}
        union all
        select 'folder:' || f.id, s.ai_policy = 'local_only'
        from folders f join spaces s on s.workspace_id = f.workspace_id and s.id = f.space_id
        where f.workspace_id = ${workspaceId} and not ${folderPathArchived(sql`f.path_ids`)}
        union all
        select 'space:' || s.id, s.ai_policy = 'local_only' from spaces s where s.workspace_id = ${workspaceId} and s.archived_at is null`);
      const places = new Map(result.rows.map((raw) => PlaceRow.parse(raw)).map((row) => [row.key, row.localOnly]));
      return new Set(
        candidates
          .filter((candidate) => {
            const localOnly = places.get(keyOf(candidate));
            return localOnly !== undefined && !(options.hideLocalOnly && localOnly);
          })
          .map((candidate) => candidate.id),
      );
    },
  };
}

export function expandChatContext(db: Database, context: ExecutionContextInput, ref: string, depth: 1 | 2, options: ChatSourceOptions): Promise<ChatSource[] | null> {
  return personRead(db, context, SPAN_NAMES.chatContextExpand, async (ctx) => {
    let expanded: ExpandContextOutput;
    try {
      expanded = await expandContext(db, ctx, { ref, depth }, chatContextScope(db, ctx.workspaceId, options));
    } catch (error) {
      if (error instanceof DomainFailure && error.error.kind === 'not_found') return null;
      throw error;
    }
    const refs = [expanded.center.ref, ...expanded.neighbors.map((neighbor) => neighbor.node.ref)];
    return present(await loadChatSources(db, ctx, refs.map((item) => ({ ref: item })), { hideLocalOnly: options.hideLocalOnly, query: null, detail: 'brief' }));
  });
}

const OptionRow = z.object({ kind: z.enum(['task', 'list', 'doc', 'file']), id: z.uuid(), label: z.string(), hint: z.string().nullable() });

export function listChatContextOptions(db: Database, context: ExecutionContextInput, input: ChatContextOptionsInput): Promise<ChatContextOptionsOutput> {
  return personRead(db, context, SPAN_NAMES.chatContextOptions, async (ctx) => {
    const request = parseOrFail(ChatContextOptionsInput, input);
    const term = (request.q ?? '').replace(/[\\%_]/g, '\\$&');
    const matches = (column: SQL) => sql`public.unaccent(lower(${column})) like '%' || public.unaccent(lower(${term}::text)) || '%' escape '\\'`;
    const wants = (kind: ChatContextKind) => request.kind === undefined || request.kind === kind;
    const limit = request.limit;
    const readable = sql`((o.type in ('task', 'doc') and o.archived_at is null) or (o.type = 'chat' and o.author_actor_id = ${ctx.actorId}))`;
    const parts: SQL[] = [];
    if (wants('task')) {
      parts.push(sql`(select 'task' as kind, i.id, i.title as label, i.ref as hint, 0 as k, row_number() over (order by i.updated_at desc, i.id) as n
        from items i where i.workspace_id = ${ctx.workspaceId} and i.type = 'task' and i.deleted_at is null and i.archived_at is null and ${matches(sql`i.title`)}
        order by n limit ${limit})`);
    }
    if (wants('list')) {
      parts.push(sql`(select 'list' as kind, l.id, l.name as label, array_to_string(array[s.name] || ${folderPathNames(sql`f.path_ids`)}, ${PATH_SEPARATOR}) as hint, 1 as k, row_number() over (order by s.position, s.id, l.position, l.id) as n
        from lists l join spaces s on s.workspace_id = l.workspace_id and s.id = l.space_id and s.archived_at is null
        left join folders f on f.workspace_id = l.workspace_id and f.id = l.folder_id
        where l.workspace_id = ${ctx.workspaceId} and l.archived_at is null and not ${folderPathArchived(sql`f.path_ids`)} and ${matches(sql`l.name`)}
        order by n limit ${limit})`);
    }
    if (wants('doc')) {
      parts.push(sql`(select 'doc' as kind, i.id, i.title as label, i.ref as hint, 2 as k, row_number() over (order by i.updated_at desc, i.id) as n
        from items i where i.workspace_id = ${ctx.workspaceId} and i.type = 'doc' and i.deleted_at is null and i.archived_at is null and ${matches(sql`i.title`)}
        order by n limit ${limit})`);
    }
    if (wants('file')) {
      parts.push(sql`(select 'file' as kind, i.id, i.title as label, i.ref as hint, 3 as k, row_number() over (order by i.updated_at desc, i.id) as n
        from files fl join items i on i.workspace_id = fl.workspace_id and i.id = fl.item_id
        where fl.workspace_id = ${ctx.workspaceId} and fl.state = 'available' and i.deleted_at is null and ${matches(sql`i.title`)}
          and exists (select 1 from attachments a join items o on o.workspace_id = a.workspace_id and o.id = a.owner_item_id and o.deleted_at is null
            where a.workspace_id = fl.workspace_id and a.file_item_id = fl.item_id and a.deleted_at is null and ${readable})
        order by n limit ${limit})`);
    }
    const result = await db.execute(sql`select kind, id, label, hint from (${sql.join(parts, sql` union all `)}) options order by k, n`);
    const items: ChatContextItem[] = result.rows.map((raw) => OptionRow.parse(raw));
    return ChatContextOptionsOutput.parse({ items });
  });
}
