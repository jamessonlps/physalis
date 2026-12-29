import { ListFavoritesOutput } from '@physalis/contracts';
import type { FavoriteItem } from '@physalis/ui';

import { parentPathText } from '../presenters/paths';
import type { HierarchyIndex } from './hierarchy';

export function favoriteItemsOf(output: ListFavoritesOutput, index: HierarchyIndex): FavoriteItem[] {
  const lists = output.lists.flatMap((favorite): FavoriteItem[] => {
    const list = index.get(favorite.listId);
    if (list === undefined) return [];
    const location = parentPathText(list.path);
    return [{ kind: 'list', id: list.id, name: list.name, location }];
  });
  const tasks = output.tasks.map((favorite): FavoriteItem => ({ kind: 'task', ref: favorite.ref, title: favorite.title }));
  return [...lists, ...tasks];
}
