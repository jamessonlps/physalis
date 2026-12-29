import { skipToken, useMutation, useQuery } from '@tanstack/react-query';
import type { CategoryColor, NewTagInput, Tag } from '@physalis/ui';
import { useMemo } from 'react';

import { deleteTag, setTaskTags } from '../../api/endpoints/tags';
import { toTag } from '../../api/mappers/tags';
import { createTag, fetchTags, isNameTaken, renameTag, setTagColor } from '../../api/workflows/tags';
import { keysAffectedByTagWrite, tagKeys } from '../../api/query-keys/tag';
import type { CreateTagResult, DataHooks, NameTakenResult, TagWriteResult, WriteResult } from '../hook-types';
import { api } from '../source';
import { useChecklistMutations } from './checklists';
import { useFieldMutations } from './fields';
import { useRecurrenceMutations } from './recurrence';
import { failureOf, NONE, requireWorkspace, toQueryResult, useActiveWorkspaceId, useInvalidate } from './shared';

const NAME_TAKEN: NameTakenResult = { ok: false, reason: 'name-taken' };

function useTagUsageQuery() {
  const workspaceId = useActiveWorkspaceId();
  return useQuery({
    queryKey: tagKeys.all(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchTags(api, workspaceId, signal),
  });
}

export function useTagList(): Tag[] {
  const { data } = useTagUsageQuery();
  return useMemo(() => data?.map(toTag) ?? NONE, [data]);
}

export const tagHooks: Pick<DataHooks, 'useTags' | 'useTagUsage' | 'useContentMutations'> = {
  useTags: useTagList,
  useTagUsage: () => toQueryResult(useTagUsageQuery()),
  useContentMutations: () => {
    const workspaceId = useActiveWorkspaceId();
    const invalidate = useInvalidate(keysAffectedByTagWrite);
    const fieldMutations = useFieldMutations();
    const recurrenceMutations = useRecurrenceMutations();
    const { mutateAsync: create } = useMutation({
      mutationFn: (input: NewTagInput) => createTag(api, requireWorkspace(workspaceId), input),
      onSettled: invalidate,
    });
    const { mutateAsync: rename } = useMutation({
      mutationFn: (input: { tagId: string; name: string }) => renameTag(api, requireWorkspace(workspaceId), input.tagId, input.name),
      onSettled: invalidate,
    });
    const { mutateAsync: recolor } = useMutation({
      mutationFn: (input: { tagId: string; color: CategoryColor }) => setTagColor(api, requireWorkspace(workspaceId), input.tagId, input.color),
      onSettled: invalidate,
    });
    const { mutateAsync: remove } = useMutation({
      mutationFn: (tagId: string) => deleteTag(api, requireWorkspace(workspaceId), tagId),
      onSettled: invalidate,
    });
    const { mutateAsync: apply } = useMutation({
      mutationFn: (input: { taskId: string; tagIds: string[] }) => setTaskTags(api, requireWorkspace(workspaceId), input.taskId, input.tagIds),
      onSettled: invalidate,
    });
    const checklists = useChecklistMutations();
    return useMemo(() => {
      const failedWrite = (error: unknown): NameTakenResult | ReturnType<typeof failureOf> => (isNameTaken(error) ? NAME_TAKEN : failureOf(error));
      return {
        ...checklists,
        ...fieldMutations,
        ...recurrenceMutations,
        createTag: async (input: NewTagInput): Promise<CreateTagResult> => {
          try {
            const created = await create(input);
            return { ok: true, id: created.id };
          } catch (error) {
            return failedWrite(error);
          }
        },
        renameTag: async (tagId: string, name: string): Promise<TagWriteResult> => {
          try {
            await rename({ tagId, name });
            return { ok: true };
          } catch (error) {
            return failedWrite(error);
          }
        },
        setTagColor: async (tagId: string, color: CategoryColor): Promise<TagWriteResult> => {
          try {
            await recolor({ tagId, color });
            return { ok: true };
          } catch (error) {
            return failedWrite(error);
          }
        },
        deleteTag: async (tagId: string): Promise<WriteResult> => {
          try {
            await remove(tagId);
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
        setTaskTags: async (taskId: string, tagIds: string[]): Promise<WriteResult> => {
          try {
            await apply({ taskId, tagIds });
            return { ok: true };
          } catch (error) {
            return failureOf(error);
          }
        },
      };
    }, [create, rename, recolor, remove, apply, checklists, fieldMutations, recurrenceMutations]);
  },
};
