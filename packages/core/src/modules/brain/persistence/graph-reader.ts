import { ContextCategory, ContextRelation, DocLocation, StatusGroup, type ContextRelation as Relation } from '@physalis/contracts';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { RELATION_RANK, type GraphEdge, type GraphNode, type GraphPlace } from '../domain/context-expansion.ts';
import type { Executor } from './embedding-spaces.ts';

export const GRAPH_EDGES_PER_NODE_MAX = 500;
const NODE_TEXT_CHARS = 600;

const RANK_SQL = sql.raw(
  `case e.relation ${Object.entries(RELATION_RANK)
    .map(([relation, rank]) => `when '${relation}' then ${String(rank)}`)
    .join(' ')} end`,
);

const EDGE_FAMILIES = `(
  (l.category = 'manual' and l.kind in ('blocks', 'related'))
  or (l.category in ('extracted', 'inferred') and l.kind = 'mentions')
)`;

const NodeColumns = z.object({
  id: z.uuid(),
  type: z.enum(['task', 'doc']),
  ref: z.string(),
  title: z.string(),
  updated_at: z.string(),
  status_group: StatusGroup.nullable(),
  text: z.string(),
  list_id: z.uuid().nullable(),
  doc_space_id: z.uuid().nullable(),
  doc_folder_id: z.uuid().nullable(),
  doc_list_id: z.uuid().nullable(),
});
type NodeColumns = z.infer<typeof NodeColumns>;

const EdgeRow = NodeColumns.extend({ origin_id: z.uuid(), relation: ContextRelation, category: ContextCategory });

function placeOf(row: NodeColumns): GraphPlace {
  if (row.type === 'task') return { kind: 'task', listId: z.uuid().parse(row.list_id) };
  const location =
    row.doc_space_id !== null
      ? { kind: 'space', id: row.doc_space_id }
      : row.doc_folder_id !== null
        ? { kind: 'folder', id: row.doc_folder_id }
        : { kind: 'list', id: row.doc_list_id };
  return { kind: 'doc', location: DocLocation.parse(location) };
}

function toNode(row: NodeColumns): GraphNode {
  return { id: row.id, ref: row.ref, title: row.title, updatedAt: row.updated_at, statusGroup: row.status_group, text: row.text, place: placeOf(row) };
}

const NODE_SELECT = sql.raw(`
  o.id, o.type, o.ref, o.title, o.updated_at as updated_raw,
  to_char(o.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at,
  s."group" as status_group,
  left(coalesce(t.description_md, d.projection_md, ''), ${String(NODE_TEXT_CHARS)}) as text,
  t.list_id as list_id,
  d.space_id as doc_space_id, d.folder_id as doc_folder_id, d.list_id as doc_list_id`);

const NODE_JOINS = sql.raw(`
  left join tasks t on t.workspace_id = o.workspace_id and t.item_id = o.id
  left join statuses s on s.workspace_id = t.workspace_id and s.id = t.status_id
  left join docs d on d.workspace_id = o.workspace_id and d.item_id = o.id`);
const NODE_VISIBLE = sql.raw(`
  o.type in ('task', 'doc') and o.deleted_at is null and o.archived_at is null
  and ((o.type = 'task' and t.item_id is not null) or (o.type = 'doc' and d.item_id is not null))`);

export interface NeighborsOptions {
  readonly relations: readonly Relation[];
}

export async function neighborsOf(executor: Executor, workspaceId: string, nodeIds: readonly string[], options: NeighborsOptions): Promise<GraphEdge[]> {
  if (nodeIds.length === 0 || options.relations.length === 0) return [];
  const ids = sql`string_to_array(${nodeIds.join(',')}, ',')::uuid[]`;
  const relations = sql`string_to_array(${options.relations.join(',')}, ',')`;
  const result = await executor.execute(sql`
    with src as materialized (
      select i.id from items i
      where i.workspace_id = ${workspaceId} and i.id = any(${ids}) and i.deleted_at is null and i.archived_at is null
    ),
    e as materialized (
      select l.from_item_id as origin_id, l.to_item_id as other_id, l.category,
        case l.kind when 'blocks' then 'blocks' when 'related' then 'related' else 'mentions' end as relation
      from src join links l on l.workspace_id = ${workspaceId} and l.from_item_id = src.id and ${sql.raw(EDGE_FAMILIES)}
      union all
      select l.to_item_id as origin_id, l.from_item_id as other_id, l.category,
        case l.kind when 'blocks' then 'blocked_by' when 'related' then 'related' else 'mentioned_by' end as relation
      from src join links l on l.workspace_id = ${workspaceId} and l.to_item_id = src.id and ${sql.raw(EDGE_FAMILIES)}
    )
    select * from (
      select e.origin_id, e.relation, e.category, n.*,
        row_number() over (
          partition by e.origin_id
          order by ${RANK_SQL}, n.updated_raw desc, split_part(n.ref, '-', 2)::int, n.id
        ) as rn
      from e
      cross join lateral (
        select ${NODE_SELECT}
        from items o
        ${NODE_JOINS}
        where o.workspace_id = ${workspaceId} and o.id = e.other_id and ${NODE_VISIBLE}
      ) n
      where e.relation = any(${relations})
    ) ranked
    where rn <= ${GRAPH_EDGES_PER_NODE_MAX}
    order by origin_id, rn
  `);
  return result.rows.map((raw) => {
    const row = EdgeRow.parse(raw);
    return { originId: row.origin_id, relation: row.relation, category: row.category, node: toNode(row) };
  });
}

export async function findGraphNode(executor: Executor, workspaceId: string, locator: string): Promise<GraphNode | null> {
  const byId = z.uuid().safeParse(locator).success;
  const result = await executor.execute(sql`
    select ${NODE_SELECT}
    from items o
    ${NODE_JOINS}
    where o.workspace_id = ${workspaceId} and ${byId ? sql`o.id = ${locator.toLowerCase()}::uuid` : sql`o.ref = ${locator}`} and ${NODE_VISIBLE}
  `);
  const [row] = result.rows;
  return row === undefined ? null : toNode(NodeColumns.parse(row));
}
