import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { fetchFavorites, setListFavorite, setTaskFavorite } from '../../api/endpoints/favorites';
import { favoriteItemsOf } from '../../api/mappers/favorites';
import { keysAffectedByFavoriteWrite, queryKeys } from '../../api/query-keys/index';
import type { DataHooks, FavoriteActions } from '../hook-types';
import { api } from '../source';
import { failureOf, NONE, requireWorkspace, useActiveWorkspaceId, useHierarchyIndex, useInvalidate } from './shared';

export function useFavoritesQuery() {
  const workspaceId = useActiveWorkspaceId();
  return useQuery({
    queryKey: queryKeys.favorites(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchFavorites(api, workspaceId, signal),
  });
}

export const favoriteHooks: Pick<DataHooks, 'useFavorites' | 'useFavoriteActions'> = {
  useFavorites: () => {
    const { index } = useHierarchyIndex();
    const favorites = useFavoritesQuery();
    return useMemo(() => (index !== null && favorites.data !== undefined ? favoriteItemsOf(favorites.data, index) : NONE), [index, favorites.data]);
  },
  useFavoriteActions: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByFavoriteWrite);
    const { mutateAsync: setTask } = useMutation({
      mutationFn: (input: { taskId: string; favorite: boolean }) => setTaskFavorite(api, requireWorkspace(workspaceId), input.taskId, input.favorite),
      onSettled: invalidate,
    });
    const { mutateAsync: setList } = useMutation({
      mutationFn: (input: { listId: string; favorite: boolean }) => setListFavorite(api, requireWorkspace(workspaceId), input.listId, input.favorite),
      onSettled: invalidate,
    });
    return useMemo(() => {
      const actions: FavoriteActions = {
        setTask: async (taskId, favorite) => {
          try {
            await setTask({ taskId, favorite });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
        setList: async (listId, favorite) => {
          try {
            await setList({ listId, favorite });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      };
      return actions;
    }, [setTask, setList]);
  },
};
