import { m } from '@physalis/i18n';
import { toast, type HierarchyTarget } from '@physalis/ui';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';

import { useDocActions } from '../data/hooks';
import { failureDescription } from './use-task-actions';

export function useDocWrites() {
  const actions = useDocActions();
  const navigate = useNavigate();

  const createIn = useCallback(
    (parent: HierarchyTarget) => {
      void actions.create(parent).then((created) => {
        if (!created.ok) {
          toast.error(m.docs.createFailed, {
            description: created.reason === 'not-found' ? m.docs.placeGone : failureDescription(created.traceId),
          });
          return;
        }
        toast.success(m.docs.created);
        void navigate({ to: '/docs/$ref', params: { ref: created.id } });
      });
    },
    [actions, navigate],
  );

  const rename = useCallback(
    (docId: string, title: string) => {
      void actions.rename(docId, title).then((renamed) => {
        if (!renamed.ok) {
          toast.error(m.docs.renameFailed, {
            description: renamed.reason === 'not-found' ? m.docs.gone : failureDescription(renamed.traceId),
          });
          return;
        }
        toast.success(m.docs.renamed, { description: title });
      });
    },
    [actions],
  );

  const openDoc = useCallback(
    (ref: string) => {
      void navigate({ to: '/docs/$ref', params: { ref } });
    },
    [navigate],
  );

  return { createIn, rename, openDoc };
}
