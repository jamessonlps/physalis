import type { DocScreenReferences } from '@physalis/ui';
import { useState } from 'react';

import { useDocReferenceActions, useDocReferences, useMentionCandidates } from '../data/hooks';
import { announceDocLink } from './announce-doc-link';

const TASK_KIND = ['task'] as const;

export function useDocReferencesPanel(ref: string): DocScreenReferences {
  const [opened, setOpened] = useState<string | null>(null);
  const [typed, setTyped] = useState<{ ref: string; term: string }>({ ref, term: '' });
  const result = useDocReferences(ref);
  const actions = useDocReferenceActions(ref);
  const term = typed.ref === ref ? typed.term : '';
  const candidates = useMentionCandidates(term.trim() === '' ? null : term, TASK_KIND);
  const data = result.status === 'success' ? result.data : null;

  return {
    open: opened === ref,
    onOpenChange: (open: boolean) => {
      setOpened(open ? ref : null);
    },
    state: result.status === 'pending' ? 'loading' : result.status === 'error' ? 'error' : 'ready',
    items: data?.items ?? [],
    total: data?.total ?? 0,
    ...(data ? { hasMore: data.hasMore, loadingMore: data.loadingMore, onLoadMore: data.loadMore } : {}),
    candidates: candidates.targets,
    search: {
      onQueryChange: (next: string) => {
        setTyped({ ref, term: next });
      },
      loading: candidates.loading,
      error: candidates.error,
      onRetry: candidates.retry,
    },
    onLinkTask: (taskRef: string) => {
      void actions.linkTask(taskRef).then((outcome) => {
        announceDocLink('doc', 'link', outcome, taskRef);
      });
    },
    onUnlinkTask: (linkId: string, taskRef: string) => {
      void actions.unlinkTask(taskRef, linkId).then((outcome) => {
        announceDocLink('doc', 'unlink', outcome, taskRef);
      });
    },
  };
}
