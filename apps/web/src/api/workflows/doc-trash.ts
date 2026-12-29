import type { HierarchyDoc, HierarchyFolder, HierarchyOutput } from '@physalis/contracts';

function without(docs: readonly HierarchyDoc[], ref: string): HierarchyDoc[] {
  const wanted = ref.toUpperCase();
  return docs.filter((doc) => doc.ref.toUpperCase() !== wanted);
}

function folderWithoutDoc(folder: HierarchyFolder, ref: string): HierarchyFolder {
  return {
    ...folder,
    docs: without(folder.docs, ref),
    folders: folder.folders.map((child) => folderWithoutDoc(child, ref)),
    lists: folder.lists.map((list) => ({ ...list, docs: without(list.docs, ref) })),
  };
}

export function hierarchyWithoutDoc(hierarchy: HierarchyOutput, ref: string): HierarchyOutput {
  return {
    ...hierarchy,
    spaces: hierarchy.spaces.map((space) => ({
      ...space,
      docs: without(space.docs, ref),
      folders: space.folders.map((folder) => folderWithoutDoc(folder, ref)),
      lists: space.lists.map((list) => ({ ...list, docs: without(list.docs, ref) })),
    })),
  };
}

export function docWriteRollsBack(result: { ok: boolean; reason?: string }): boolean {
  return !result.ok && result.reason !== 'not-found' && result.reason !== 'already-archived';
}
