import { TagsSettingsScreen, toast } from '@physalis/ui';
import { createFileRoute } from '@tanstack/react-router';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import type { CreateTagResult, TagWriteResult, WriteResult } from '../../../data/hook-types';
import { screenStateOf, useContentMutations, useRetry, useTagUsage } from '../../../data/hooks';

export const Route = createFileRoute('/_app/settings/tags')({ component: TagsRoute });

function traceNote(traceId: string | null): string {
  return traceId === null ? '' : ` ${m.common.traceId({ traceId })}`;
}

function saveErrorOf(result: Exclude<CreateTagResult | TagWriteResult | WriteResult, { ok: true }>, action: 'create' | 'save' | 'delete'): string {
  if (result.reason === 'name-taken') return m.organize.tagNameTakenNothing;
  if (result.reason === 'not-found') return m.organize.tagGone;
  return `${m.organize.tagWriteFailed({ action })}${traceNote(result.traceId)}`;
}

function TagsRoute() {
  const tags = useTagUsage();
  const mutations = useContentMutations();
  const retry = useRetry();
  const [saveError, setSaveError] = useState<string | null>(null);

  function report(result: CreateTagResult | TagWriteResult | WriteResult, action: 'create' | 'save' | 'delete', success?: () => void) {
    if (result.ok) {
      setSaveError(null);
      success?.();
      return;
    }
    setSaveError(saveErrorOf(result, action));
  }

  return (
    <TagsSettingsScreen
      state={screenStateOf(tags)}
      tags={tags.data ?? []}
      saveError={saveError}
      onCreateTag={(input) => {
        void mutations.createTag(input).then((result) => {
          report(result, 'create', () => {
            toast.success(m.organize.tagCreated, { description: input.name });
          });
        });
      }}
      onRenameTag={(tagId, name) => {
        void mutations.renameTag(tagId, name).then((result) => {
          report(result, 'save', () => {
            toast.success(m.organize.tagRenamed, { description: name });
          });
        });
      }}
      onChangeTagColor={(tagId, color) => {
        void mutations.setTagColor(tagId, color).then((result) => {
          report(result, 'save');
        });
      }}
      onDeleteTag={(tagId) => {
        const tag = tags.data?.find((item) => item.id === tagId);
        void mutations.deleteTag(tagId).then((result) => {
          report(result, 'delete', () => {
            toast.success(m.organize.tagDeleted, { description: tag?.name ?? '' });
          });
        });
      }}
      onRetry={retry}
    />
  );
}
