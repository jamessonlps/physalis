import type { Locator, Page } from '@playwright/test';

import { call, idOf, isRecord, listAt } from './fields-and-views-kit.ts';

export interface TreeNode {
  id: string;
  name: string;
  folders: TreeNode[];
  lists: TreeNode[];
  docs: { id: string; ref: string; title: string }[];
}

export function treeNode(value: unknown): TreeNode {
  if (!isRecord(value)) throw new Error('the hierarchy brings a node that is not an object');
  const docs = Array.isArray(value['docs']) ? value['docs'] : [];
  return {
    id: idOf(value, 'id'),
    name: typeof value['name'] === 'string' ? value['name'] : '',
    folders: (Array.isArray(value['folders']) ? value['folders'] : []).map(treeNode),
    lists: (Array.isArray(value['lists']) ? value['lists'] : []).map(treeNode),
    docs: docs.map((doc) => ({ id: idOf(doc, 'id'), ref: idOf(doc, 'ref'), title: isRecord(doc) && typeof doc['title'] === 'string' ? doc['title'] : '' })),
  };
}

export async function spacesOf(page: Page, workspaceId: string): Promise<TreeNode[]> {
  return listAt(await call(page, 'GET', `/workspaces/${workspaceId}/hierarchy`), 'spaces').map(treeNode);
}

export function shapeOf(folders: readonly TreeNode[]): unknown {
  return folders.map((folder) => [folder.name, shapeOf(folder.folders), folder.lists.map((list) => list.name)]);
}

export async function make(page: Page, workspaceId: string, kind: 'spaces' | 'folders' | 'lists', body: Record<string, unknown>): Promise<string> {
  return idOf(await call(page, 'POST', `/workspaces/${workspaceId}/${kind}`, body), 'id');
}

export const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Spaces' });

export function row(page: Page, name: string): Locator {
  return sidebar(page).locator('[data-slot="sidebar-move-row"]').filter({ hasText: name }).last();
}
