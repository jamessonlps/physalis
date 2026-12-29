import type { Tag, TagUsage } from '@physalis/ui';
import { useMemo } from 'react';

import { tagUsage } from './selectors/lists';
import * as content from './engine/content';
import type { ContentMutations, QueryResult, DataHooks, WriteResult } from '../hook-types';
import { useAppState, useSimulatedPending, failure, PENDING, success, settle } from './shared';

export function buildContentMutations(): ContentMutations {
  return {
    createTag: (input) => settle(() => ({ ok: true, id: content.createTag(input) })),
    renameTag: (tagId, name) =>
      settle(() => {
        content.renameTag(tagId, name);
        return { ok: true };
      }),
    setTagColor: (tagId, color) =>
      settle(() => {
        content.setTagColor(tagId, color);
        return { ok: true };
      }),
    deleteTag: (tagId) =>
      settle(() => {
        content.deleteTag(tagId);
        return { ok: true };
      }),
    setTaskTags: (taskId, tagIds) =>
      settle(() => {
        content.setTaskTags(taskId, tagIds);
        return { ok: true };
      }),
    setTaskField: (taskId, fieldId, value) =>
      settle((): WriteResult => {
        content.setTaskFields(taskId, { [fieldId]: value });
        return { ok: true };
      }),
    setRecurrence: (taskId, recurrence) =>
      settle((): WriteResult => {
        content.setRecurrence(taskId, recurrence);
        return { ok: true };
      }),
    createField: (draft) => settle(() => ({ ok: true, id: content.createField(draft) })),
    updateField: (fieldId, draft) =>
      settle(() => {
        content.updateField(fieldId, draft);
        return { ok: true };
      }),
    deleteField: (fieldId) =>
      settle(() => {
        content.deleteField(fieldId);
        return { ok: true };
      }),
    applyChecklist: (taskId, change) =>
      settle(() => {
        content.applyChecklist(taskId, change);
        return { ok: true };
      }),
  };
}

function useTags(): Tag[] {
  const state = useAppState();
  return state.tags;
}

function useTagUsage(): QueryResult<TagUsage[]> {
  const state = useAppState();
  const pending = useSimulatedPending('tags', state.simulation.slow);
  const data = useMemo(() => tagUsage(state), [state]);
  if (state.simulation.listError) return failure("Couldn't load tags.");
  return pending ? PENDING : success(data);
}

function useContentMutations(): ContentMutations {
  return useMemo(buildContentMutations, []);
}

export const tagHooks: Pick<DataHooks, 'useTags' | 'useTagUsage' | 'useContentMutations'> = { useTags, useTagUsage, useContentMutations };
