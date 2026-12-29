import { ChatStructureAction, ChatStructureActionKind, DocRef, WorkspaceId, type ChatDocCardState } from '@physalis/contracts';
import { chatStructureActions, docs, folders, items, lists, spaces } from '@physalis/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { cardPlaces, containerOf, STRUCTURE_ACTION_NODE, StoredPlace, structureCardOf, type StructureActionRow } from '../domain/chat-structure-actions.ts';
import { readPlaceNames, type NamedPlace } from '../../hierarchy/index.ts';
import { folderPathArchived, type Transaction } from '../../../shared/persistence/index.ts';

const NodeRow = z.object({ id: z.uuid(), spaceId: z.uuid(), parentId: z.uuid().nullable(), position: z.string(), archived: z.boolean() });
const DocNodeRow = z.object({
  id: z.uuid(),
  ref: DocRef,
  location: z.object({ kind: z.enum(['space', 'folder', 'list']), id: z.uuid() }),
  spaceId: z.uuid(),
  position: z.string(),
  archived: z.boolean(),
  deleted: z.boolean(),
});

export const NodeState = z.object({
  place: StoredPlace,
  archived: z.boolean(),
  ref: DocRef.nullable(),
  deleted: z.boolean(),
});
export type NodeState = z.infer<typeof NodeState>;

interface NodeIds {
  readonly folders: readonly string[];
  readonly lists: readonly string[];
  readonly spaces: readonly string[];
  readonly docs: readonly string[];
}

const docPlaceArchived = sql`exists (
  select 1 from spaces node_space
  left join lists node_list on node_list.workspace_id = ${docs.workspaceId} and node_list.id = ${docs.listId}
  left join folders node_folder on node_folder.workspace_id = ${docs.workspaceId} and node_folder.id = coalesce(${docs.folderId}, node_list.folder_id)
  where node_space.workspace_id = ${docs.workspaceId} and node_space.id = coalesce(${docs.spaceId}, node_folder.space_id, node_list.space_id)
    and (node_space.archived_at is not null or node_list.archived_at is not null or ${folderPathArchived(sql`node_folder.path_ids`)}))`;

export async function readNodesNow(tx: Transaction, workspaceId: WorkspaceId, ids: NodeIds): Promise<Map<string, NodeState>> {
  const asNode = (row: unknown, container: (parsed: z.infer<typeof NodeRow>) => NamedPlace | null): [string, NodeState] => {
    const parsed = NodeRow.parse(row);
    return [parsed.id, { place: { container: container(parsed), spaceId: parsed.spaceId, position: parsed.position }, archived: parsed.archived, ref: null, deleted: false }];
  };
  const folderRows =
    ids.folders.length === 0
      ? []
      : await tx
          .select({
            id: folders.id,
            spaceId: folders.spaceId,
            parentId: folders.parentFolderId,
            position: folders.position,
            archived: sql<boolean>`${spaces.archivedAt} is not null or ${folderPathArchived(folders.pathIds)}`,
          })
          .from(folders)
          .innerJoin(spaces, and(eq(spaces.workspaceId, folders.workspaceId), eq(spaces.id, folders.spaceId)))
          .where(and(eq(folders.workspaceId, workspaceId), inArray(folders.id, [...ids.folders])));
  const listRows =
    ids.lists.length === 0
      ? []
      : await tx
          .select({
            id: lists.id,
            spaceId: lists.spaceId,
            parentId: lists.folderId,
            position: lists.position,
            archived: sql<boolean>`${lists.archivedAt} is not null or ${spaces.archivedAt} is not null or ${folderPathArchived(folders.pathIds)}`,
          })
          .from(lists)
          .innerJoin(spaces, and(eq(spaces.workspaceId, lists.workspaceId), eq(spaces.id, lists.spaceId)))
          .leftJoin(folders, and(eq(folders.workspaceId, lists.workspaceId), eq(folders.id, lists.folderId)))
          .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, [...ids.lists])));
  const spaceRows =
    ids.spaces.length === 0
      ? []
      : await tx
          .select({ id: spaces.id, spaceId: spaces.id, parentId: sql<null>`null`, position: spaces.position, archived: sql<boolean>`${spaces.archivedAt} is not null` })
          .from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, [...ids.spaces])));
  const docRows =
    ids.docs.length === 0
      ? []
      : await tx
          .select({
            id: items.id,
            ref: items.ref,
            location: sql<unknown>`case when ${docs.spaceId} is not null then json_build_object('kind', 'space', 'id', ${docs.spaceId})
              when ${docs.folderId} is not null then json_build_object('kind', 'folder', 'id', ${docs.folderId})
              else json_build_object('kind', 'list', 'id', ${docs.listId}) end`,
            spaceId: sql<string>`coalesce(${docs.spaceId}, (select f.space_id from folders f where f.workspace_id = ${docs.workspaceId} and f.id = ${docs.folderId}), (select l.space_id from lists l where l.workspace_id = ${docs.workspaceId} and l.id = ${docs.listId}))`,
            position: docs.position,
            archived: sql<boolean>`${items.archivedAt} is not null or ${docPlaceArchived}`,
            deleted: sql<boolean>`${items.deletedAt} is not null`,
          })
          .from(items)
          .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
          .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, [...ids.docs])));
  return new Map([
    ...folderRows.map((row) => asNode(row, (node) => containerOf(node.spaceId, node.parentId))),
    ...listRows.map((row) => asNode(row, (node) => containerOf(node.spaceId, node.parentId))),
    ...spaceRows.map((row) => asNode(row, () => null)),
    ...docRows.map((row): [string, NodeState] => {
      const doc = DocNodeRow.parse(row);
      return [doc.id, { place: { container: doc.location, spaceId: doc.spaceId, position: doc.position }, archived: doc.archived || doc.deleted, ref: doc.ref, deleted: doc.deleted }];
    }),
  ]);
}

export const StoredRow = z.object({
  id: z.uuid(),
  messageId: z.uuid(),
  action: ChatStructureActionKind,
  folderId: z.uuid().nullable(),
  listId: z.uuid().nullable(),
  docId: z.uuid().nullable(),
  spaceId: z.uuid().nullable(),
  name: z.string(),
  before: StoredPlace.nullable(),
  after: StoredPlace,
  activityId: z.uuid(),
  state: z.enum(['applied', 'undone']),
});
export type StoredRow = z.infer<typeof StoredRow>;

export const STORED_COLUMNS = {
  id: chatStructureActions.id,
  messageId: chatStructureActions.messageId,
  action: chatStructureActions.action,
  folderId: chatStructureActions.folderId,
  listId: chatStructureActions.listId,
  docId: chatStructureActions.docId,
  spaceId: chatStructureActions.spaceId,
  name: chatStructureActions.name,
  before: chatStructureActions.before,
  after: chatStructureActions.after,
  activityId: chatStructureActions.activityId,
  state: chatStructureActions.state,
};

export function nodeIdOf(row: StoredRow): string {
  return z.uuid().parse(row.folderId ?? row.listId ?? row.docId ?? row.spaceId);
}

export function nodeIdsOf(rows: readonly StoredRow[]): NodeIds {
  const idsOf = (kind: 'folder' | 'list' | 'doc' | 'space') => rows.filter((row) => STRUCTURE_ACTION_NODE[row.action] === kind).map(nodeIdOf);
  return { folders: idsOf('folder'), lists: idsOf('list'), spaces: idsOf('space'), docs: idsOf('doc') };
}

function nodeStateOf(node: { readonly archived: boolean; readonly deleted: boolean }): ChatDocCardState {
  if (node.deleted) return 'trash';
  return node.archived ? 'archived' : 'active';
}

async function cardsOf(tx: Transaction, workspaceId: WorkspaceId, rows: readonly StoredRow[]): Promise<{ readonly messageId: string; readonly card: ChatStructureAction }[]> {
  const now = await readNodesNow(tx, workspaceId, nodeIdsOf(rows));
  const cardRows = rows.map((row) => {
    const node = NodeState.parse(now.get(nodeIdOf(row)));
    const cardRow: StructureActionRow = {
      id: row.id,
      action: row.action,
      nodeId: nodeIdOf(row),
      ref: node.ref,
      name: row.name,
      before: row.before,
      after: row.after,
      state: row.state,
      nodeState: nodeStateOf(node),
    };
    return { messageId: row.messageId, cardRow };
  });
  const names = await readPlaceNames(tx, workspaceId, cardPlaces(cardRows.map(({ cardRow }) => cardRow)));
  return cardRows.map(({ messageId, cardRow }) => ({ messageId, card: structureCardOf(cardRow, names) }));
}

export async function cardOf(tx: Transaction, workspaceId: WorkspaceId, row: StoredRow): Promise<ChatStructureAction> {
  return ChatStructureAction.parse((await cardsOf(tx, workspaceId, [row]))[0]?.card);
}

export async function storedStructureActions(tx: Transaction, workspace: string, messageIds: readonly string[]): Promise<Map<string, ChatStructureAction[]>> {
  const workspaceId = WorkspaceId.parse(workspace);
  const byMessage = new Map<string, ChatStructureAction[]>();
  if (messageIds.length === 0) return byMessage;
  const found = await tx
    .select(STORED_COLUMNS)
    .from(chatStructureActions)
    .where(and(eq(chatStructureActions.workspaceId, workspaceId), inArray(chatStructureActions.messageId, [...messageIds])))
    .orderBy(asc(chatStructureActions.messageId), asc(chatStructureActions.seq));
  for (const { messageId, card } of await cardsOf(tx, workspaceId, found.map((row) => StoredRow.parse(row)))) {
    byMessage.set(messageId, [...(byMessage.get(messageId) ?? []), card]);
  }
  return byMessage;
}
