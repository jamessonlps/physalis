import type { UndoContainerKind } from '@physalis/contracts';

export interface ContainerChildren {
  readonly tasks: readonly { readonly id: string; readonly listId: string }[];
  readonly docs: readonly {
    readonly id: string;
    readonly spaceId: string | null;
    readonly folderId: string | null;
    readonly listId: string | null;
  }[];
  readonly lists: readonly { readonly id: string; readonly spaceId: string; readonly folderId: string | null }[];
  readonly folders: readonly { readonly id: string; readonly spaceId: string; readonly parentFolderId: string | null }[];
}

export interface CountedChildren {
  readonly task: (id: string) => boolean;
  readonly doc: (id: string) => boolean;
  readonly container: (id: string) => boolean;
}

export const EVERY_CHILD: CountedChildren = { task: () => true, doc: () => true, container: () => true };

export function containerHasVisibleChild(kind: UndoContainerKind, id: string, children: ContainerChildren, counted: CountedChildren = EVERY_CHILD): boolean {
  const doc = (entry: ContainerChildren['docs'][number]) => counted.doc(entry.id);
  switch (kind) {
    case 'list':
      return children.tasks.some((task) => task.listId === id && counted.task(task.id)) || children.docs.some((entry) => entry.listId === id && doc(entry));
    case 'folder':
      return (
        children.folders.some((folder) => folder.parentFolderId === id && counted.container(folder.id)) ||
        children.lists.some((list) => list.folderId === id && counted.container(list.id)) ||
        children.docs.some((entry) => entry.folderId === id && doc(entry))
      );
    case 'space':
      return (
        children.folders.some((folder) => folder.spaceId === id && folder.parentFolderId === null && counted.container(folder.id)) ||
        children.lists.some((list) => list.spaceId === id && list.folderId === null && counted.container(list.id)) ||
        children.docs.some((entry) => entry.spaceId === id && doc(entry))
      );
  }
}
