import { HierarchyOutput, type StatusGroup as ApiStatusGroup, type CategoryColor, type HierarchyDoc, type HierarchyFolder, type HierarchyList } from '@physalis/contracts';
import { STATUS_GROUP_LABEL, type StatusGroup, type Status, type DocNode, type FolderNode, type SpaceNode, type PathSegment, type ListOption } from '@physalis/ui';

import type { StructureKind } from '../endpoints/hierarchy';
import { pathText, parentPathText } from '../presenters/paths';

const GROUPS: Record<ApiStatusGroup, StatusGroup> = { not_started: 'not-started', active: 'active', closed: 'closed' };

export function toStatusGroup(group: ApiStatusGroup): StatusGroup {
  return GROUPS[group];
}

export function toStatus(status: { id: string; name: string; group: ApiStatusGroup; color: CategoryColor }): Status {
  return { id: status.id, name: status.name, group: toStatusGroup(status.group), color: status.color };
}

export function fallbackStatus(id: string, group: StatusGroup): Status {
  return { id, name: STATUS_GROUP_LABEL[group], group };
}

export function toDocNodes(docs: readonly HierarchyDoc[]): { docs: DocNode[] } | Record<string, never> {
  if (docs.length === 0) return {};
  return { docs: docs.map((doc) => ({ id: doc.ref, title: doc.title })) };
}

type HierarchySpace = HierarchyOutput['spaces'][number];

export type TreeEntry =
  | { readonly kind: 'folder'; readonly folder: HierarchyFolder; readonly ancestors: readonly HierarchyFolder[] }
  | { readonly kind: 'list'; readonly list: HierarchyList; readonly folders: readonly HierarchyFolder[] };

export function walkFolders(space: HierarchySpace): TreeEntry[] {
  const inFolder = (folder: HierarchyFolder, ancestors: readonly HierarchyFolder[]): TreeEntry[] => {
    const holding = [...ancestors, folder];
    return [
      { kind: 'folder', folder, ancestors },
      ...folder.folders.flatMap((child) => inFolder(child, holding)),
      ...folder.lists.map((list): TreeEntry => ({ kind: 'list', list, folders: holding })),
    ];
  };
  return [...space.folders.flatMap((folder) => inFolder(folder, [])), ...space.lists.map((list): TreeEntry => ({ kind: 'list', list, folders: [] }))];
}

export function allLists(hierarchy: HierarchyOutput): HierarchyList[] {
  return hierarchy.spaces.flatMap((space) => walkFolders(space).flatMap((entry) => (entry.kind === 'list' ? [entry.list] : [])));
}

export function countDocs(hierarchy: HierarchyOutput): number {
  return hierarchy.spaces.reduce(
    (total, space) =>
      total + space.docs.length + walkFolders(space).reduce((sum, entry) => sum + (entry.kind === 'folder' ? entry.folder.docs.length : entry.list.docs.length), 0),
    0,
  );
}

export function toSpaceNodes(hierarchy: HierarchyOutput): SpaceNode[] {
  const listNode = (list: HierarchyList) => ({ id: list.id, name: list.name, openCount: list.openCount, ...toDocNodes(list.docs) });
  const folderNode = (folder: HierarchyFolder): FolderNode => ({
    id: folder.id,
    name: folder.name,
    ...(folder.folders.length === 0 ? {} : { folders: folder.folders.map(folderNode) }),
    lists: folder.lists.map(listNode),
    ...toDocNodes(folder.docs),
  });
  return hierarchy.spaces.map((space) => ({
    id: space.id,
    name: space.name,
    folders: space.folders.map(folderNode),
    lists: space.lists.map(listNode),
    ...toDocNodes(space.docs),
  }));
}

function segmentsOf(space: HierarchySpace, folders: readonly HierarchyFolder[]): PathSegment[] {
  return [{ id: space.id, name: space.name, kind: 'space' }, ...folders.map((folder): PathSegment => ({ id: folder.id, name: folder.name, kind: 'folder' }))];
}

export interface IndexedList {
  id: string;
  name: string;
  openCount: number;
  path: PathSegment[];
  location: string;
  statuses: Status[];
  defaultStatus: Partial<Record<StatusGroup, Status>>;
}

export type HierarchyIndex = ReadonlyMap<string, IndexedList>;

export function hierarchyIndex(hierarchy: HierarchyOutput): HierarchyIndex {
  const index = new Map<string, IndexedList>();
  for (const space of hierarchy.spaces) {
    const add = (list: HierarchyList, parents: PathSegment[]) => {
      const path: PathSegment[] = [...parents, { id: list.id, name: list.name, kind: 'list' }];
      index.set(list.id, {
        id: list.id,
        name: list.name,
        openCount: list.openCount,
        path,
        location: pathText(path),
        statuses: list.statuses.map(toStatus),
        defaultStatus: Object.fromEntries(list.statuses.filter((status) => status.isDefault).map((status) => [toStatusGroup(status.group), toStatus(status)])),
      });
    };
    for (const entry of walkFolders(space)) if (entry.kind === 'list') add(entry.list, segmentsOf(space, entry.folders));
  }
  return index;
}

export function statusIn(index: HierarchyIndex, listId: string, statusId: string, group: StatusGroup): Status {
  return index.get(listId)?.statuses.find((status) => status.id === statusId) ?? fallbackStatus(statusId, group);
}

export function listOptionsOf(index: HierarchyIndex): ListOption[] {
  return [...index.values()].map((list) => ({
    id: list.id,
    name: list.name,
    location: parentPathText(list.path),
  }));
}

export function pathOfNode(hierarchy: HierarchyOutput, kind: StructureKind, id: string): PathSegment[] | null {
  for (const space of hierarchy.spaces) {
    if (kind === 'space' && space.id === id) return segmentsOf(space, []);
    for (const entry of walkFolders(space)) {
      if (kind === 'folder' && entry.kind === 'folder' && entry.folder.id === id) return segmentsOf(space, [...entry.ancestors, entry.folder]);
      if (kind === 'list' && entry.kind === 'list' && entry.list.id === id) return [...segmentsOf(space, entry.folders), { id, name: entry.list.name, kind: 'list' }];
    }
  }
  return null;
}
