import { CustomFieldsSettingsScreen, toast } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import type { CreateFieldResult, FieldWriteResult } from '../../../data/hook-types';
import { screenStateOf, useContentMutations, useFieldUsage, useListOptions, useRetry } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/fields')({ component: FieldsRoute });

function traceNote(traceId: string | null): string {
  return traceId === null ? '' : ` ${m.common.traceId({ traceId })}`;
}

function saveErrorOf(result: Exclude<CreateFieldResult | FieldWriteResult, { ok: true }>, action: 'create' | 'save' | 'delete'): string {
  if (result.reason === 'name-taken') return m.organize.fieldNameTakenNothing;
  if (result.reason === 'native-name') return m.organize.fieldNameNative;
  if (result.reason === 'options-changed') return m.organize.fieldOptionsChanged;
  if (result.reason === 'not-found') return m.organize.fieldGone;
  return `${m.organize.fieldWriteFailed({ action })}${traceNote(result.traceId)}`;
}

function FieldsRoute() {
  const fields = useFieldUsage();
  const lists = useListOptions();
  const mutations = useContentMutations();
  const retry = useRetry();
  const [saveError, setSaveError] = useState<string | null>(null);

  function report(result: CreateFieldResult | FieldWriteResult, action: 'create' | 'save' | 'delete', success: () => void) {
    if (result.ok) {
      setSaveError(null);
      success();
      return;
    }
    setSaveError(saveErrorOf(result, action));
  }

  return (
    <CustomFieldsSettingsScreen
      state={screenStateOf(fields)}
      fields={fields.data ?? []}
      lists={lists}
      saveError={saveError}
      onCreateField={(draft) => {
        void mutations.createField(draft).then((result) => {
          report(result, 'create', () => {
            toast.success(m.organize.fieldCreated, { description: draft.name });
          });
        });
      }}
      onUpdateField={(fieldId, draft) => {
        void mutations.updateField(fieldId, draft).then((result) => {
          report(result, 'save', () => {
            toast.success(m.organize.fieldSaved, { description: draft.name });
          });
        });
      }}
      onDeleteField={(fieldId) => {
        const field = fields.data?.find((item) => item.field.id === fieldId);
        void mutations.deleteField(fieldId).then((result) => {
          report(result, 'delete', () => {
            toast.success(m.organize.fieldDeleted, { description: field?.field.name ?? '' });
          });
        });
      }}
      onRetry={retry}
    />
  );
}
