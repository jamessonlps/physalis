import { toast, type TaskScreenPullRequests } from '@physalis/ui';
import { useRef } from 'react';

import {
  pullRequestLinkRefusalText,
  pullRequestUnlinkedToast,
  pullRequestUnlinkRefusalText,
  PULL_REQUEST_UNLINK_FAILED_TITLE,
} from '../../api/presenters/github';
import { useTaskPullRequestActions, useTaskPullRequests, type TaskView } from '../../data/hooks';

export function useTaskPullRequestsSection(view: TaskView | null, retry: () => void): TaskScreenPullRequests {
  const result = useTaskPullRequests(view?.detail.ref);
  const actions = useTaskPullRequestActions(view?.detail.id, view?.detail.ref);
  const unlinking = useRef(new Set<string>());
  return {
    state: result.status === 'pending' ? 'loading' : result.status === 'error' ? 'error' : 'ready',
    items: result.status === 'success' ? result.data : [],
    onRetry: retry,
    onLink: async (text: string) => {
      const outcome = await actions.link(text);
      return outcome === 'ok' ? null : pullRequestLinkRefusalText(outcome);
    },
    onUnlink: (id: string, label: string) => {
      if (unlinking.current.has(id)) return;
      unlinking.current.add(id);
      void actions
        .unlink(id)
        .then((outcome) => {
          if (outcome === 'ok') {
            const { title, description } = pullRequestUnlinkedToast(label);
            toast(title, { description });
          } else if (outcome !== 'already-unlinked') {
            toast.error(PULL_REQUEST_UNLINK_FAILED_TITLE, { description: pullRequestUnlinkRefusalText(outcome) });
          }
        })
        .finally(() => {
          unlinking.current.delete(id);
        });
    },
  };
}
