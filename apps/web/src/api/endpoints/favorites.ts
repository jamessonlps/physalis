import { ListFavoritesOutput, FavoriteWriteResponse } from '@physalis/contracts';

import type { ApiClient } from '../core/client';
import { workspacePath, withSignal } from '../core/paths';

export async function fetchFavorites(client: ApiClient, workspaceId: string, signal?: AbortSignal): Promise<ListFavoritesOutput> {
  return client.read({ path: workspacePath(workspaceId, 'favorites'), schema: ListFavoritesOutput, ...withSignal(signal) });
}

export async function setListFavorite(client: ApiClient, workspaceId: string, listId: string, favorite: boolean): Promise<FavoriteWriteResponse> {
  return client.write({
    method: favorite ? 'PUT' : 'DELETE',
    path: workspacePath(workspaceId, 'favorites', 'lists', listId),
    schema: FavoriteWriteResponse,
  });
}

export async function setTaskFavorite(client: ApiClient, workspaceId: string, taskId: string, favorite: boolean): Promise<FavoriteWriteResponse> {
  return client.write({
    method: favorite ? 'PUT' : 'DELETE',
    path: workspacePath(workspaceId, 'favorites', 'tasks', taskId),
    schema: FavoriteWriteResponse,
  });
}
