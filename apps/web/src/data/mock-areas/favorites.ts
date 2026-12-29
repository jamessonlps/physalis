import type { FavoriteItem } from '@physalis/ui';
import { useMemo } from 'react';

import { favoritesOf } from './selectors/lists';
import * as content from './engine/content';
import type { FavoriteActions, DataHooks } from '../hook-types';
import { useAppState, settle } from './shared';

export function buildFavoriteActions(): FavoriteActions {
  return {
    setTask: (taskId, favorite) =>
      settle(() => {
        content.setTaskFavorite(taskId, favorite);
        return { ok: true };
      }),
    setList: (listId, favorite) =>
      settle(() => {
        content.setListFavorite(listId, favorite);
        return { ok: true };
      }),
  };
}

function useFavorites(): FavoriteItem[] {
  const state = useAppState();
  return useMemo(() => favoritesOf(state), [state]);
}

function useFavoriteActions(): FavoriteActions {
  return useMemo(buildFavoriteActions, []);
}

export const favoriteHooks: Pick<DataHooks, 'useFavorites' | 'useFavoriteActions'> = { useFavorites, useFavoriteActions };
