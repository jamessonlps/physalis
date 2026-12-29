import type { Attachment } from '@physalis/ui';
import { useMemo } from 'react';

import { docByIdOrRef } from './selectors/docs';
import { attachmentsOf } from './selectors/task-detail';
import { getState } from './engine/store';
import * as workspace from './engine/workspace';
import type { AttachmentActions, AttachmentOwner, QueryResult, DataHooks, WriteResult } from '../hook-types';
import { useAppState, success, settle } from './shared';

function ownerId(owner: { kind: 'task' | 'doc'; id: string }): string {
  return owner.kind === 'doc' ? (docByIdOrRef(getState(), owner.id)?.id ?? owner.id) : owner.id;
}

export function buildAttachmentActions(owner: { kind: 'task' | 'doc'; id: string } | null): AttachmentActions {
  return {
    upload: (files) =>
      settle(() => {
        if (owner !== null) workspace.startUploads({ kind: owner.kind, id: ownerId(owner) }, files);
      }),
    retry: (attachmentId) =>
      settle(() => {
        workspace.retryUpload(attachmentId);
      }),
    remove: (attachmentId) =>
      settle((): WriteResult => {
        workspace.removeAttachment(attachmentId);
        return { ok: true };
      }),
  };
}

function useAttachments(owner: AttachmentOwner | null): QueryResult<Attachment[]> {
  const state = useAppState();
  const kind = owner?.kind;
  const id = owner?.id;
  return useMemo(
    () => success(kind === undefined || id === undefined ? [] : attachmentsOf(state, kind, kind === 'doc' ? (docByIdOrRef(state, id)?.id ?? id) : id)),
    [state, kind, id],
  );
}

function useAttachmentActions(owner: AttachmentOwner | null): AttachmentActions {
  const kind = owner?.kind;
  const id = owner?.id;
  return useMemo(() => buildAttachmentActions(kind === undefined || id === undefined ? null : { kind, id }), [kind, id]);
}

export const attachmentHooks: Pick<DataHooks, 'useAttachments' | 'useAttachmentActions'> = { useAttachments, useAttachmentActions };
