import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { isListFavorite } from '../../api/workflows/favorites';
import { createStructure, fetchHierarchy, renameStructure, type StructureInput } from '../../api/endpoints/hierarchy';
import { listOptionsOf, toSpaceNodes } from '../../api/mappers/hierarchy';
import { revokeConnection, updateConnection } from '../../api/endpoints/connections';
import { connectionRefusalOf } from '../../api/presenters/connections';
import { createConnection } from '../../api/workflows/connections';
import { createStructureMoveQueue, moveStructure } from '../../api/workflows/structure-move';
import { readLocalOnlySpaceIds } from './ai-settings';
import { keysAffectedByAgentWrite, keysAffectedByStructureWrite, queryKeys } from '../../api/query-keys/index';
import type { AppMutations, ConnectionEditResult, CreateConnectionResult, CreateNodeResult, DataHooks, WriteResult } from '../hook-types';
import { api } from '../source';
import { useAccountMutations } from './account';
import { useFavoritesQuery } from './favorites';
import { useRecentItems, useRecentMutations } from './recent';
import {
  combine,
  failureOf,
  NONE,
  requireWorkspace,
  success,
  useActiveWorkspaceId,
  useHierarchyIndex,
  useHierarchyQuery,
  useSelfActorId,
  useInvalidate,
} from './shared';

const NO_PALETTE = { tasks: NONE, lists: NONE, recent: NONE };

const MOVE_QUEUE = createStructureMoveQueue();

export const structureHooks: Pick<
  DataHooks,
  'useHierarchy' | 'useList' | 'useListStatuses' | 'useListOptions' | 'usePaletteData' | 'useAppMutations'
> = {
  useHierarchy: () => {
    const hierarchy = useHierarchyQuery();
    const spaces = useMemo(() => (hierarchy.data ? toSpaceNodes(hierarchy.data) : null), [hierarchy.data]);
    return spaces === null ? combine([hierarchy], () => NONE) : success(spaces);
  },
  useList: (listId) => {
    const { hierarchy, index } = useHierarchyIndex();
    const favorites = useFavoritesQuery();
    const favorite = isListFavorite(favorites.data, listId);
    const list = useMemo(() => {
      const found = index?.get(listId);
      return found ? { id: found.id, name: found.name, favorite, path: found.path, statuses: found.statuses, openCount: found.openCount } : null;
    }, [index, listId, favorite]);
    return index === null ? combine([hierarchy], () => null) : success(list);
  },
  useListStatuses: (listId) => {
    const { index } = useHierarchyIndex();
    return index?.get(listId)?.statuses ?? NONE;
  },
  useListOptions: () => {
    const { index } = useHierarchyIndex();
    return useMemo(() => (index ? listOptionsOf(index) : NONE), [index]);
  },
  usePaletteData: () => {
    const { index } = useHierarchyIndex();
    const recent = useRecentItems();
    return useMemo(() => (index ? { ...NO_PALETTE, lists: listOptionsOf(index), recent } : { ...NO_PALETTE, recent }), [index, recent]);
  },
  useAppMutations: () => {
    const queryClient = useQueryClient();
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByStructureWrite);
    const invalidateAgents = useInvalidate(keysAffectedByAgentWrite);
    const account = useAccountMutations();
    const selfActorId = useSelfActorId();
    const recent = useRecentMutations();
    const { mutateAsync: createToken, reset: forgetToken } = useMutation({
      gcTime: 0,
      mutationFn: async (input: Parameters<typeof createConnection>[2]) => {
        const id = requireWorkspace(workspaceId);
        const hierarchy = await queryClient.query({ queryKey: queryKeys.hierarchy(id), queryFn: ({ signal }) => fetchHierarchy(api, id, signal), staleTime: 'static' });
        return createConnection(api, id, input, hierarchy, selfActorId);
      },
      onSettled: invalidateAgents,
    });
    const { mutateAsync: editConnection } = useMutation({
      mutationFn: (request: { connectionId: string; edit: Parameters<typeof updateConnection>[3] }) =>
        updateConnection(api, requireWorkspace(workspaceId), request.connectionId, request.edit),
      onSettled: invalidateAgents,
    });
    const { mutateAsync: revokeToken } = useMutation({
      mutationFn: (connectionId: string) => revokeConnection(api, requireWorkspace(workspaceId), connectionId),
      onSettled: invalidateAgents,
    });
    const { mutateAsync: createNode } = useMutation({
      mutationFn: async (input: StructureInput) => {
        const id = requireWorkspace(workspaceId);
        const hierarchy = await queryClient.query({
          queryKey: queryKeys.hierarchy(id),
          queryFn: ({ signal }) => fetchHierarchy(api, id, signal),
          staleTime: 'static',
        });
        return createStructure(api, id, hierarchy, input);
      },
      onSettled: invalidate,
    });
    const { mutateAsync: renameNode } = useMutation({
      mutationFn: (input: Parameters<typeof renameStructure>[2]) => renameStructure(api, requireWorkspace(workspaceId), input),
      onSettled: invalidate,
    });
    const moveNode = useCallback(
      (request: Parameters<AppMutations['moveNode']>[0]) => {
        const id = requireWorkspace(workspaceId);
        return moveStructure({ client: api, queryClient, queue: MOVE_QUEUE, workspaceId: id, readLocalOnly: () => readLocalOnlySpaceIds(queryClient, id) }, request);
      },
      [queryClient, workspaceId],
    );
    return useMemo(
      () => ({
        ...account,
        ...recent,
        moveNode,
        renameNode: async (...[kind, id, name]: Parameters<AppMutations['renameNode']>): Promise<WriteResult> => {
          try {
            await renameNode({ kind, id, name });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
        createNode: async (...[kind, parent, name]: Parameters<AppMutations['createNode']>): Promise<CreateNodeResult> => {
          try {
            const id = await createNode({ kind, parent, name });
            return id === null ? { ok: false, reason: 'not-found' } : { ok: true, id };
          } catch (error) {
            return failureOf(error);
          }
        },
        createConnection: async (input: Parameters<typeof createConnection>[2]): Promise<CreateConnectionResult> => {
          try {
            const created = await createToken(input);
            forgetToken();
            if (created.secret === null) return { ok: false, reason: 'secret-lost', token: created.token };
            return { ok: true, token: created.token, secret: created.secret };
          } catch (error) {
            const refusal = connectionRefusalOf(error);
            return refusal === null ? failureOf(error) : { ok: false, reason: refusal };
          }
        },
        updateConnection: async (connectionId: string, edit: Parameters<typeof updateConnection>[3]): Promise<ConnectionEditResult> => {
          try {
            await editConnection({ connectionId, edit });
            return { ok: true };
          } catch (error) {
            const refusal = connectionRefusalOf(error);
            return refusal === null ? failureOf(error) : { ok: false, reason: refusal };
          }
        },
        revokeConnection: async (connectionId: string): Promise<WriteResult> => {
          try {
            await revokeToken(connectionId);
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      }),
      [account, recent, moveNode, createNode, renameNode, createToken, forgetToken, editConnection, revokeToken],
    );
  },
};
