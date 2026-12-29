import type { TaskScreenDocs, TaskScreenMentions } from '@physalis/ui';
import { useState } from 'react';

import { useDocWrites } from '../use-doc-navigation';
import { useMentionCandidates, useTaskDocActions, useTaskDocs, type TaskView } from '../../data/hooks';
import { announceDocLink } from '../announce-doc-link';

const MENTION_KINDS = ['task', 'doc'] as const;
const DOC_KIND = ['doc'] as const;

export function useTaskDocsSection(view: TaskView | null, retry: () => void): { docs: TaskScreenDocs; mentions: TaskScreenMentions } {
  const taskId = view?.detail.id;
  const result = useTaskDocs(view?.detail.ref);
  const actions = useTaskDocActions(taskId);
  const { openDoc } = useDocWrites();
  const [mentionTyped, setMentionTyped] = useState<{ taskId: string | undefined; term: string | null }>({ taskId: undefined, term: null });
  const [linkTyped, setLinkTyped] = useState<{ taskId: string | undefined; term: string }>({ taskId: undefined, term: '' });
  const mentionTerm = mentionTyped.taskId === taskId ? mentionTyped.term : null;
  const linkTerm = linkTyped.taskId === taskId ? linkTyped.term : '';
  const mentionCandidates = useMentionCandidates(mentionTerm, MENTION_KINDS);
  const linkCandidates = useMentionCandidates(linkTerm, DOC_KIND);
  const data = result.status === 'success' ? result.data : null;

  const docs: TaskScreenDocs = {
    state: result.status === 'pending' ? 'loading' : result.status === 'error' ? 'error' : 'ready',
    items: data?.items ?? [],
    ...(data ? { total: data.total, hasMore: data.hasMore, loadingMore: data.loadingMore, onLoadMore: data.loadMore, titles: data.titles } : {}),
    onRetry: retry,
    candidates: linkCandidates.targets,
    search: {
      onQueryChange: (term: string) => {
        setLinkTyped({ taskId, term });
      },
      loading: linkCandidates.loading,
      error: linkCandidates.error,
      onRetry: linkCandidates.retry,
    },
    onLink: (ref: string) => {
      void actions.link(ref).then((outcome) => {
        announceDocLink('task', 'link', outcome, ref);
      });
    },
    onUnlink: (linkId: string, ref: string) => {
      void actions.unlink(linkId).then((outcome) => {
        announceDocLink('task', 'unlink', outcome, ref);
      });
    },
    onOpen: openDoc,
  };

  const mentions: TaskScreenMentions = {
    options: mentionCandidates.options,
    loading: mentionCandidates.loading,
    error: mentionCandidates.error,
    onRetry: mentionCandidates.retry,
    onQueryChange: (term: string | null) => {
      setMentionTyped({ taskId, term });
    },
  };

  return { docs, mentions };
}
