import type { ChatListInfo, ChatOpenPage } from '@physalis/ai';
import { CHAT_LISTS_MAX, type ChatHere, type HierarchyFolder, type HierarchyOutput } from '@physalis/contracts';
import { joinNamePath } from '@physalis/core';

interface DocEntry {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly localOnly: boolean;
}

export interface ChatHierarchy {
  readonly lists: readonly ChatListInfo[];
  readonly docs: readonly DocEntry[];
}

export function flattenHierarchy(tree: HierarchyOutput, localOnly: ReadonlySet<string>): ChatHierarchy {
  const lists: ChatListInfo[] = [];
  const docs: DocEntry[] = [];
  for (const space of tree.spaces) {
    const isLocal = localOnly.has(space.id);
    const addList = (list: HierarchyOutput['spaces'][number]['lists'][number], where: readonly string[]) => {
      lists.push({ id: list.id, name: list.name, where: joinNamePath(where), spaceId: space.id, localOnly: isLocal, statuses: list.statuses.map((status) => ({ name: status.name, group: status.group })) });
      docs.push(...list.docs.map((doc) => ({ ...doc, localOnly: isLocal })));
    };
    const addFolder = (folder: HierarchyFolder, above: readonly string[]): void => {
      const where = [...above, folder.name];
      for (const child of folder.folders) addFolder(child, where);
      for (const list of folder.lists) addList(list, where);
      docs.push(...folder.docs.map((doc) => ({ ...doc, localOnly: isLocal })));
    };
    for (const folder of space.folders) addFolder(folder, [space.name]);
    for (const list of space.lists) addList(list, [space.name]);
    docs.push(...space.docs.map((doc) => ({ ...doc, localOnly: isLocal })));
  }
  return { lists, docs };
}

export function fold(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

export function listPath(list: ChatListInfo): string {
  return joinNamePath([list.where, list.name]);
}

export function pickLists(hierarchy: ChatHierarchy, query: string | null, hideLocalOnly: boolean): { readonly lists: ChatListInfo[]; readonly more: number } {
  const needle = query === null ? null : fold(query);
  const matching = hierarchy.lists.filter((list) => !(hideLocalOnly && list.localOnly) && (needle === null || fold(listPath(list)).includes(needle)));
  return { lists: matching.slice(0, CHAT_LISTS_MAX), more: Math.max(0, matching.length - CHAT_LISTS_MAX) };
}

export interface OpenTask {
  readonly ref: string;
  readonly title: string;
  readonly listId: string;
  readonly archived: boolean;
}

export function resolvePage(here: ChatHere | null, hierarchy: ChatHierarchy, task: OpenTask | null, hideLocalOnly: boolean): ChatOpenPage | null {
  const page = pageOf(here, hierarchy, task);
  if (page === null) return null;
  const isLocal = page.kind === 'list' ? page.list.localOnly : page.localOnly;
  return hideLocalOnly && isLocal ? null : page;
}

function pageOf(here: ChatHere | null, hierarchy: ChatHierarchy, task: OpenTask | null): ChatOpenPage | null {
  switch (here?.kind) {
    case undefined:
      return null;
    case 'list': {
      const list = hierarchy.lists.find((candidate) => candidate.id === here.id);
      return list === undefined ? null : { kind: 'list', list };
    }
    case 'task': {
      const list = task === null || task.archived ? undefined : hierarchy.lists.find((candidate) => candidate.id === task.listId);
      return task === null || list === undefined ? null : { kind: 'task', ref: task.ref, title: task.title, list: { id: list.id, name: list.name }, localOnly: list.localOnly };
    }
    case 'doc': {
      const doc = hierarchy.docs.find((candidate) => candidate.id === here.id || candidate.ref === here.id);
      return doc === undefined ? null : { kind: 'doc', ref: doc.ref, title: doc.title, localOnly: doc.localOnly };
    }
  }
}
