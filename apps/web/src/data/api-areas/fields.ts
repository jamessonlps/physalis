import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CustomFieldData, CustomFieldDraft, CustomFieldDef } from '@physalis/ui';
import { useMemo } from 'react';

import { fieldKeys, keysAffectedByFieldValueWrite, keysAffectedByFieldWrite } from '../../api/query-keys/field';
import { deleteField } from '../../api/endpoints/fields';
import { fieldRefusalOf } from '../../api/presenters/fields';
import { createField, fetchFields, fieldsActiveIn, updateField } from '../../api/workflows/fields';
import { setTaskFields } from '../../api/workflows/task-fields';
import type { ContentMutations, CreateFieldResult, DataHooks, FieldWriteResult, WriteResult } from '../hook-types';
import { api } from '../source';
import { failureOf, NONE, requireWorkspace, toQueryResult, useActiveWorkspaceId, useInvalidate } from './shared';

function useFieldUsageQuery() {
  const workspaceId = useActiveWorkspaceId();
  return useQuery({
    queryKey: fieldKeys.all(workspaceId ?? ''),
    queryFn: workspaceId === null ? skipToken : ({ signal }) => fetchFields(api, workspaceId, signal),
  });
}

function failedFieldWrite(error: unknown): ReturnType<typeof failureOf> | { ok: false; reason: 'name-taken' | 'native-name' | 'options-changed' } {
  const refusal = fieldRefusalOf(error);
  return refusal === null ? failureOf(error) : { ok: false, reason: refusal };
}

export function useFieldList(): CustomFieldDef[] {
  const { data } = useFieldUsageQuery();
  return useMemo(() => data?.map((usage) => usage.field) ?? NONE, [data]);
}

export function useListFields(listId: string | undefined): CustomFieldDef[] {
  const { data } = useFieldUsageQuery();
  return useMemo(() => (data === undefined ? NONE : fieldsActiveIn(data, listId)), [data, listId]);
}

export const fieldHooks: Pick<DataHooks, 'useFieldUsage' | 'useListFields'> = {
  useFieldUsage: () => toQueryResult(useFieldUsageQuery()),
  useListFields,
};

export function useFieldMutations(): Pick<ContentMutations, 'createField' | 'updateField' | 'deleteField' | 'setTaskField'> {
  const workspaceId = useActiveWorkspaceId();
  const invalidate = useInvalidate(keysAffectedByFieldWrite);
  const invalidateValues = useInvalidate(keysAffectedByFieldValueWrite);
  const queryClient = useQueryClient();
  const { mutateAsync: create } = useMutation({
    mutationFn: (draft: CustomFieldDraft) => createField(api, requireWorkspace(workspaceId), draft),
    onSettled: invalidate,
  });
  const { mutateAsync: save } = useMutation({
    mutationFn: (input: { fieldId: string; draft: CustomFieldDraft; existingOptionIds: readonly string[] }) =>
      updateField(api, requireWorkspace(workspaceId), input.fieldId, input.draft, input.existingOptionIds),
    onSettled: invalidate,
  });
  const { mutateAsync: remove } = useMutation({
    mutationFn: (fieldId: string) => deleteField(api, requireWorkspace(workspaceId), fieldId),
    onSettled: invalidate,
  });
  const { mutateAsync: setValue } = useMutation({
    mutationFn: (input: { taskId: string; fieldId: string; value: CustomFieldData }) =>
      setTaskFields(api, requireWorkspace(workspaceId), input.taskId, { [input.fieldId]: input.value }),
    onSettled: invalidateValues,
  });
  return useMemo(
    () => ({
      setTaskField: async (taskId: string, fieldId: string, value: CustomFieldData): Promise<WriteResult> => {
        try {
          await setValue({ taskId, fieldId, value });
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      },
      createField: async (draft: CustomFieldDraft): Promise<CreateFieldResult> => {
        try {
          const created = await create(draft);
          return { ok: true, id: created.id };
        } catch (error) {
          return failedFieldWrite(error);
        }
      },
      updateField: async (fieldId: string, draft: CustomFieldDraft): Promise<FieldWriteResult> => {
        try {
          const known = await queryClient.query({
            queryKey: fieldKeys.all(requireWorkspace(workspaceId)),
            queryFn: ({ signal }) => fetchFields(api, requireWorkspace(workspaceId), signal),
            staleTime: 'static',
          });
          const existingOptionIds = known.find((item) => item.field.id === fieldId)?.field.options.map((option) => option.id) ?? [];
          await save({ fieldId, draft, existingOptionIds });
          return { ok: true };
        } catch (error) {
          return failedFieldWrite(error);
        }
      },
      deleteField: async (fieldId: string): Promise<FieldWriteResult> => {
        try {
          await remove(fieldId);
          return { ok: true };
        } catch (error) {
          return failureOf(error);
        }
      },
    }),
    [create, save, remove, setValue, queryClient, workspaceId],
  );
}
