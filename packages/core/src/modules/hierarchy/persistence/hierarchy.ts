import {
  HierarchyDoc,
  HierarchyFolder,
  HierarchyList,
  HierarchyOutput,
  HierarchySpace,
  type ExecutionContextInput,
} from '@physalis/contracts';
import { docs, folders, items, lists, spaces, statuses, tasks, type Database } from '@physalis/db';
import { SPAN_NAMES, withSpan } from '@physalis/telemetry';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseContext } from '../../../shared/domain/index.ts';
import { assertActorInWorkspace, folderPathArchived } from '../../../shared/persistence/index.ts';
import { FEATURES, spanAttributes } from '../../../shared/persistence/index.ts';
import { visibleTask } from '../../../shared/persistence/index.ts';
import { inTransaction } from '../../../shared/persistence/index.ts';

type ListNode = z.input<typeof HierarchyList>;
type FolderNode = z.input<typeof HierarchyFolder>;
type SpaceNode = z.input<typeof HierarchySpace>;
type DocNode = z.input<typeof HierarchyDoc>;

const OpenCountRow = z.object({ listId: z.uuid(), openCount: z.int() });

function pushTo<Value>(map: Map<string, Value[]>, key: string, value: Value): void {
  const current = map.get(key);
  if (current === undefined) map.set(key, [value]);
  else current.push(value);
}

export async function getHierarchy(db: Database, context: ExecutionContextInput): Promise<HierarchyOutput> {
  const ctx = parseContext(context);
  return withSpan(SPAN_NAMES.hierarchyRead, spanAttributes(ctx, FEATURES.hierarchy), () =>
    inTransaction(db, async (tx) => {
      await assertActorInWorkspace(tx, ctx);
      const workspaceId = ctx.workspaceId;
      const spaceRows = await tx
        .select({ id: spaces.id, name: spaces.name })
        .from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), isNull(spaces.archivedAt)))
        .orderBy(asc(spaces.position), asc(spaces.id));
      const folderRows = await tx
        .select({ id: folders.id, spaceId: folders.spaceId, parentFolderId: folders.parentFolderId, name: folders.name })
        .from(folders)
        .where(and(eq(folders.workspaceId, workspaceId), sql`not ${folderPathArchived(folders.pathIds)}`))
        .orderBy(asc(folders.position), asc(folders.id));
      const listRows = await tx
        .select({ id: lists.id, spaceId: lists.spaceId, folderId: lists.folderId, name: lists.name })
        .from(lists)
        .where(and(eq(lists.workspaceId, workspaceId), isNull(lists.archivedAt)))
        .orderBy(asc(lists.position), asc(lists.id));
      const statusRows = await tx
        .select({
          id: statuses.id,
          listId: statuses.listId,
          name: statuses.name,
          color: statuses.color,
          group: statuses.group,
          isDefault: statuses.isDefault,
        })
        .from(statuses)
        .where(eq(statuses.workspaceId, workspaceId))
        .orderBy(asc(statuses.group), asc(statuses.position), asc(statuses.id));
      const docRows = await tx
        .select({
          id: items.id,
          ref: items.ref,
          title: items.title,
          placeId: sql<string>`coalesce(${docs.spaceId}, ${docs.folderId}, ${docs.listId})`,
        })
        .from(docs)
        .innerJoin(items, and(eq(items.workspaceId, docs.workspaceId), eq(items.id, docs.itemId)))
        .where(and(eq(items.workspaceId, workspaceId), isNull(items.deletedAt), isNull(items.archivedAt)))
        .orderBy(asc(docs.position), asc(items.id));
      const openRows = await tx
        .select({ listId: tasks.listId, openCount: sql<number>`(count(*))::int` })
        .from(tasks)
        .innerJoin(items, and(eq(items.workspaceId, tasks.workspaceId), eq(items.id, tasks.itemId)))
        .innerJoin(statuses, and(eq(statuses.workspaceId, tasks.workspaceId), eq(statuses.id, tasks.statusId)))
        .where(and(visibleTask(workspaceId), isNull(tasks.parentTaskId), ne(statuses.group, 'closed')))
        .groupBy(tasks.listId);

      const openCounts = new Map(openRows.map((row) => OpenCountRow.parse(row)).map((row) => [row.listId, row.openCount]));
      const statusesByList = new Map<string, ListNode['statuses']>();
      for (const { listId, ...status } of statusRows) pushTo(statusesByList, listId, status);
      const docsByPlace = new Map<string, DocNode[]>();
      for (const { placeId, ...doc } of docRows) pushTo(docsByPlace, placeId, doc);
      const listsByFolder = new Map<string, ListNode[]>();
      const listsBySpace = new Map<string, ListNode[]>();
      for (const list of listRows) {
        const node = {
          id: list.id,
          name: list.name,
          openCount: openCounts.get(list.id) ?? 0,
          statuses: statusesByList.get(list.id) ?? [],
          docs: docsByPlace.get(list.id) ?? [],
        };
        pushTo(list.folderId === null ? listsBySpace : listsByFolder, list.folderId ?? list.spaceId, node);
      }
      const folderRowsByParent = new Map<string, (typeof folderRows)[number][]>();
      for (const folder of folderRows) pushTo(folderRowsByParent, folder.parentFolderId ?? folder.spaceId, folder);
      const folderNode = (folder: (typeof folderRows)[number]): FolderNode => ({
        id: folder.id,
        name: folder.name,
        folders: (folderRowsByParent.get(folder.id) ?? []).map(folderNode),
        lists: listsByFolder.get(folder.id) ?? [],
        docs: docsByPlace.get(folder.id) ?? [],
      });
      const tree: SpaceNode[] = spaceRows.map((space) => ({
        id: space.id,
        name: space.name,
        folders: (folderRowsByParent.get(space.id) ?? []).map(folderNode),
        lists: listsBySpace.get(space.id) ?? [],
        docs: docsByPlace.get(space.id) ?? [],
      }));
      return HierarchyOutput.parse({ spaces: tree });
    }),
  );
}
