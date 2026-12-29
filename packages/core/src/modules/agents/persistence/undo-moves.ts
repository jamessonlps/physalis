import { AiPolicy, DocLocation, type AgentSessionId, type ExecutionContext, type WorkspaceId } from '@physalis/contracts';
import { activity, docs, folders, items, lists, spaces } from '@physalis/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { moveBackInTransaction, siblingsIn, type MoveBackOptions } from '../../docs/index.ts';
import { sitsInGapOf, type NamedPlace } from '../../hierarchy/index.ts';
import { uuidArray, type Transaction } from '../../../shared/persistence/index.ts';
import {
  moveGroups,
  moveKey,
  MOVE_UNDO_OPERATIONS,
  samePlace,
  type MoveActivityRecord,
  type MoveForest,
  type MoveGroup,
  type PlannedMove,
} from '../domain/undo-moves.ts';

const MoveRow = z.object({ id: z.uuid(), operation: z.string(), itemId: z.uuid().nullable(), before: z.unknown(), after: z.unknown() });

export async function sessionMoveActivities(tx: Transaction, workspaceId: WorkspaceId, sessionId: AgentSessionId, agentActorId: string): Promise<MoveActivityRecord[]> {
  const rows = await tx
    .select({ id: activity.id, operation: activity.operation, itemId: activity.itemId, before: activity.before, after: activity.after })
    .from(activity)
    .where(
      and(
        eq(activity.workspaceId, workspaceId),
        eq(activity.sessionId, sessionId),
        eq(activity.actorId, agentActorId),
        inArray(activity.operation, [...MOVE_UNDO_OPERATIONS]),
        sql`not (${activity.operation} = 'move_doc' and ${activity.itemId} is null)`,
      ),
    )
    .orderBy(asc(activity.createdAt), asc(activity.id));
  return rows.map((row) => MoveRow.parse(row));
}

const SpaceRow = z.object({ id: z.uuid(), archived: z.boolean(), aiPolicy: AiPolicy, name: z.string() });
const FolderRow = z.object({ id: z.uuid(), spaceId: z.uuid(), parentFolderId: z.uuid().nullable(), archived: z.boolean(), name: z.string() });
const ListRow = z.object({ id: z.uuid(), spaceId: z.uuid(), folderId: z.uuid().nullable(), archived: z.boolean(), name: z.string() });
const DocRow = z.object({
  id: z.uuid(),
  ref: z.string(),
  title: z.string(),
  archived: z.boolean(),
  location: z
    .object({ spaceId: z.uuid().nullable(), folderId: z.uuid().nullable(), listId: z.uuid().nullable() })
    .transform((row): unknown => (row.spaceId !== null ? { kind: 'space', id: row.spaceId } : row.folderId !== null ? { kind: 'folder', id: row.folderId } : { kind: 'list', id: row.listId }))
    .pipe(DocLocation),
});
const OtherMoveRow = z.object({ target: z.uuid(), operation: z.string() });

function placesOf(group: MoveGroup): NamedPlace[] {
  return [group.first.place, group.last.place].filter((place) => place !== null);
}

export interface MoveUndoReads {
  readonly activities: readonly MoveActivityRecord[];
  readonly forest: MoveForest;
  readonly movedAfter: ReadonlySet<string>;
  readonly inPlace: ReadonlySet<string>;
}

export async function readMoveUndo(tx: Transaction, workspaceId: WorkspaceId, activities: readonly MoveActivityRecord[], sessionId: AgentSessionId, agentActorId: string, lock: boolean): Promise<MoveUndoReads> {
  const groups = moveGroups(activities);
  const empty = { activities, forest: { spaces: new Map(), folders: new Map(), lists: new Map(), docs: new Map() }, movedAfter: new Set<string>(), inPlace: new Set<string>() };
  if (groups.length === 0) return empty;
  const targets = (kind: MoveGroup['kind']) => groups.filter((group) => group.kind === kind).map((group) => group.id);
  const docRows = (
    await tx
      .select({
        id: items.id,
        ref: items.ref,
        title: items.title,
        archived: sql<boolean>`${items.archivedAt} is not null or ${items.deletedAt} is not null`,
        location: { spaceId: docs.spaceId, folderId: docs.folderId, listId: docs.listId },
      })
      .from(items)
      .innerJoin(docs, and(eq(docs.workspaceId, items.workspaceId), eq(docs.itemId, items.id)))
      .where(and(eq(items.workspaceId, workspaceId), inArray(items.id, targets('doc'))))
  ).map((row) => DocRow.parse(row));
  const places = [...groups.flatMap(placesOf), ...docRows.map((doc) => doc.location)];
  const placeIds = (kind: NamedPlace['kind']) => places.filter((place) => place.kind === kind).map((place) => place.id);
  const listIds = [...new Set([...targets('list'), ...placeIds('list')])];
  const listRows = (
    await tx
      .select({ id: lists.id, spaceId: lists.spaceId, folderId: lists.folderId, archived: sql<boolean>`${lists.archivedAt} is not null`, name: lists.name })
      .from(lists)
      .where(and(eq(lists.workspaceId, workspaceId), inArray(lists.id, listIds)))
  ).map((row) => ListRow.parse(row));
  const seeds = [...new Set([...targets('folder'), ...placeIds('folder'), ...listRows.flatMap((list) => (list.folderId === null ? [] : [list.folderId]))])];
  const folderRows = (
    await tx
      .select({ id: folders.id, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId, archived: sql<boolean>`${folders.archivedAt} is not null`, name: folders.name })
      .from(folders)
      .where(
        and(
          eq(folders.workspaceId, workspaceId),
          sql`(${folders.pathIds} && ${uuidArray(seeds)} or ${folders.id} in (select unnest(seed.path_ids) from folders as seed where seed.workspace_id = ${workspaceId}::uuid and seed.id = any(${uuidArray(seeds)})))`,
        ),
      )
  ).map((row) => FolderRow.parse(row));
  const spaceIds = [...new Set([...targets('space'), ...placeIds('space'), ...listRows.map((list) => list.spaceId), ...folderRows.map((folder) => folder.spaceId)])];
  const spaceRows = (
    await tx
      .select({ id: spaces.id, archived: sql<boolean>`${spaces.archivedAt} is not null`, aiPolicy: spaces.aiPolicy, name: spaces.name })
      .from(spaces)
      .where(and(eq(spaces.workspaceId, workspaceId), inArray(spaces.id, spaceIds)))
  ).map((row) => SpaceRow.parse(row));
  if (lock) {
    await tx.execute(sql`select id from spaces where workspace_id = ${workspaceId}::uuid and id = any(${uuidArray(spaceIds)}) order by id for share`);
    await tx.execute(sql`select id from folders where workspace_id = ${workspaceId}::uuid and id = any(${uuidArray(targets('folder'))}) order by id for no key update`);
    await tx.execute(sql`select id from lists where workspace_id = ${workspaceId}::uuid and id = any(${uuidArray(targets('list'))}) order by id for no key update`);
    await tx.execute(sql`select item_id from docs where workspace_id = ${workspaceId}::uuid and item_id = any(${uuidArray(targets('doc'))}) order by item_id for no key update`);
    await tx.execute(sql`select id from spaces where workspace_id = ${workspaceId}::uuid and id = any(${uuidArray(targets('space'))}) order by id for no key update`);
  }
  const forest: MoveForest = {
    spaces: new Map(spaceRows.map(({ id, ...space }) => [id, space])),
    folders: new Map(folderRows.map(({ id, ...folder }) => [id, folder])),
    lists: new Map(listRows.map(({ id, ...list }) => [id, list])),
    docs: new Map(docRows.map(({ id, ...doc }) => [id, doc])),
  };
  return { activities, forest, movedAfter: await movedAfterSession(tx, workspaceId, groups, sessionId, agentActorId), inPlace: await alreadyInPlace(tx, workspaceId, groups, forest) };
}

async function movedAfterSession(tx: Transaction, workspaceId: WorkspaceId, groups: readonly MoveGroup[], sessionId: AgentSessionId, agentActorId: string): Promise<Set<string>> {
  const target = (alias: 'other' | 'last') => sql.raw(`coalesce(${alias}.item_id, (${alias}.after ->> 'id')::uuid)`);
  const rows = await tx.execute(sql`
    select distinct ${target('other')} as target, other.operation
    from activity as last
    join activity as other
      on other.workspace_id = last.workspace_id and other.operation = last.operation and ${target('other')} = ${target('last')}
      and (other.created_at, other.id) > (last.created_at, last.id)
      and not coalesce(other.session_id = ${sessionId}::uuid and other.actor_id = ${agentActorId}::uuid, false)
    where last.workspace_id = ${workspaceId}::uuid and last.id = any(${uuidArray(groups.map((group) => group.activityId))})`);
  const moved = new Set(rows.rows.map((row) => OtherMoveRow.parse(row).target));
  return new Set(groups.filter((group) => moved.has(group.id)).map((group) => moveKey(group.kind, group.id)));
}

function spaceOfPlace(forest: MoveForest, place: NamedPlace): string {
  if (place.kind === 'space') return place.id;
  return z.uuid().parse(place.kind === 'folder' ? forest.folders.get(place.id)?.spaceId : forest.lists.get(place.id)?.spaceId);
}

async function alreadyInPlace(tx: Transaction, workspaceId: WorkspaceId, groups: readonly MoveGroup[], forest: MoveForest): Promise<Set<string>> {
  const inPlace = new Set<string>();
  const places = currentPlaces(forest);
  for (const group of groups) {
    const place = group.first.place;
    const current = places.get(moveKey(group.kind, group.id));
    if (current === undefined || !samePlace(current, place)) continue;
    const container = place === null ? null : { ...place, spaceId: spaceOfPlace(forest, place) };
    const siblings = await siblingsIn(tx, workspaceId, group.kind, container);
    const node = siblings.find((sibling) => sibling.id === group.id);
    if (node !== undefined && sitsInGapOf(siblings, node, group.first.position)) inPlace.add(moveKey(group.kind, group.id));
  }
  return inPlace;
}

function currentPlaces(forest: MoveForest): Map<string, NamedPlace | null> {
  const container = (spaceId: string, folderId: string | null): NamedPlace => (folderId === null ? { kind: 'space', id: spaceId } : { kind: 'folder', id: folderId });
  return new Map<string, NamedPlace | null>([
    ...[...forest.spaces.keys()].map((id) => [moveKey('space', id), null] as const),
    ...[...forest.folders].map(([id, folder]) => [moveKey('folder', id), container(folder.spaceId, folder.parentFolderId)] as const),
    ...[...forest.lists].map(([id, list]) => [moveKey('list', id), container(list.spaceId, list.folderId)] as const),
    ...[...forest.docs].map(([id, doc]) => [moveKey('doc', id), doc.location] as const),
  ]);
}

export async function applyMoveBack(tx: Transaction, ctx: ExecutionContext, planned: PlannedMove, options: MoveBackOptions): Promise<boolean> {
  if (planned.request === null) return false;
  return moveBackInTransaction(tx, ctx, { kind: planned.kind, id: planned.id, request: planned.request }, options);
}
