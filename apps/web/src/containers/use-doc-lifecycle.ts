import { m } from '@physalis/i18n';
import { DOC_ARCHIVED_TOAST, DOC_TRASHED_TOAST, toast, TRASH_UNDO_LABEL } from '@physalis/ui';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';

import { restoreDocRefusalText } from '../api/presenters/archived-docs';
import { archiveDocRefusalText, deleteDocRefusalText, restoreDocFromTrashRefusalText } from '../api/presenters/doc-trash';
import { useDocActions, useTrashMutations } from '../data/hooks';
import { failureDescription } from './use-task-actions';

function traceOf(result: { reason: string; traceId?: string | null }): string | null {
  return result.reason === 'failed' ? (result.traceId ?? null) : null;
}

export interface DocLeaveOptions {
  leave: boolean;
}

export function useDocLifecycle() {
  const docs = useDocActions();
  const trash = useTrashMutations();
  const navigate = useNavigate();

  const leave = useCallback(
    (options: DocLeaveOptions) => {
      if (options.leave) void navigate({ to: '/docs' });
    },
    [navigate],
  );

  const archive = useCallback(
    (ref: string, options: DocLeaveOptions) => {
      void docs.archive(ref).then((result) => {
        if (!result.ok) {
          toast.error(m.docs.archiveFailed({ ref }), { description: archiveDocRefusalText(result) ?? failureDescription(traceOf(result)) });
          return;
        }
        leave(options);
        toast(DOC_ARCHIVED_TOAST, {
          description: ref,
          action: {
            label: TRASH_UNDO_LABEL,
            onClick: () => {
              void docs.restore(ref).then((undone) => {
                if (undone.ok) toast(m.docs.archiveUndone, { description: ref });
                else toast.error(m.docs.archiveUndoFailed({ ref }), { description: restoreDocRefusalText(undone) ?? failureDescription(traceOf(undone)) });
              });
            },
          },
        });
      });
    },
    [docs, leave],
  );

  const remove = useCallback(
    (ref: string, options: DocLeaveOptions) => {
      void docs.delete(ref).then((result) => {
        if (!result.ok) {
          toast.error(m.docs.deleteFailed({ ref }), { description: deleteDocRefusalText(result) ?? failureDescription(traceOf(result)) });
          return;
        }
        leave(options);
        toast(DOC_TRASHED_TOAST, {
          description: ref,
          action: {
            label: TRASH_UNDO_LABEL,
            onClick: () => {
              void trash.restoreDoc(ref).then((undone) => {
                if (undone.ok) toast(m.docs.deleteUndone, { description: ref });
                else toast.error(m.docs.deleteUndoFailed({ ref }), { description: restoreDocFromTrashRefusalText(undone) ?? failureDescription(traceOf(undone)) });
              });
            },
          },
        });
      });
    },
    [docs, trash, leave],
  );

  return { archive, remove };
}
