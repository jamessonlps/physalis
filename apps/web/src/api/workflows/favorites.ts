import { ListFavoritesOutput } from '@physalis/contracts';
import type { FavoriteItem } from '@physalis/ui';

export function isListFavorite(output: ListFavoritesOutput | undefined, listId: string): boolean {
  return output?.lists.some((favorite) => favorite.listId === listId) ?? false;
}

export function isTaskFavorite(items: readonly FavoriteItem[], ref: string): boolean {
  return items.some((item) => item.kind === 'task' && item.ref === ref);
}
