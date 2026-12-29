import { m } from '@physalis/i18n';
import {
  DOC_VERSION_RESTORED_TOAST,
  docVersionRefusalText,
  nextDocVersionRestoreState,
  toast,
  TRASH_UNDO_LABEL,
  type DocScreenVersions,
  type DocVersionCompareMode,
  type DocVersionRestoreState,
} from '@physalis/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { DOC_VERSION_STILL_RESTORING, DOC_VERSION_UNCHANGED_TEXT } from '../api/presenters/doc-versions';
import { undoRequestOf, type DocVersionRestoreOutcome } from '../api/workflows/doc-versions';
import { useDocVersion, useDocVersionActions, useDocVersions } from '../data/hooks';
import type { DocVersionRestoreInput } from '../data/hook-types';
import { failureDescription } from './use-task-actions';
import { useChatNavigation } from './use-chat-navigation';

const IDLE: DocVersionRestoreState = { kind: 'idle' };

export function useDocVersionsPanel(ref: string, readOnly: boolean): DocScreenVersions {
  const [open, setOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compare, setCompare] = useState<DocVersionCompareMode>('previous');
  const [restore, setRestore] = useState<DocVersionRestoreState>(IDLE);
  const list = useDocVersions(ref, open);
  const version = useDocVersion(ref, open ? selectedId : null, compare);
  const actions = useDocVersionActions(ref);
  const { openChat } = useChatNavigation();

  useEffect(() => {
    setOpen(false);
    setSelectedId(null);
    setRestore(IDLE);
  }, [ref]);

  const current = list.data?.current ?? null;

  const settle = useCallback(
    (outcome: DocVersionRestoreOutcome, undo: (request: { versionId: string; baseVersionId: string }) => void) => {
      switch (outcome.kind) {
        case 'restored': {
          setRestore((state) => nextDocVersionRestoreState(state, { kind: 'succeed' }));
          setSelectedId(null);
          const request = undoRequestOf(outcome);
          toast(DOC_VERSION_RESTORED_TOAST, {
            description: ref,
            ...(request === null ? {} : { action: { label: TRASH_UNDO_LABEL, onClick: () => { undo(request); } } }),
          });
          return;
        }
        case 'refused':
          setRestore((state) => nextDocVersionRestoreState(state, { kind: 'refuse', reason: outcome.reason }));
          return;
        case 'unchanged':
          setRestore(IDLE);
          toast(DOC_VERSION_UNCHANGED_TEXT, { description: ref });
          return;
        case 'still-restoring':
          setRestore(IDLE);
          toast(DOC_VERSION_STILL_RESTORING, { description: ref });
          return;
        case 'failed':
          setRestore(IDLE);
          toast.error(m.docs.versionRestoreFailed({ ref }), { description: failureDescription(outcome.traceId) });
      }
    },
    [ref],
  );

  const run = useCallback(
    (input: DocVersionRestoreInput, target: { kind: 'version' } | { kind: 'hunk'; hunkId: string }) => {
      setRestore((state) => nextDocVersionRestoreState(state, { kind: 'start', target }));
      const undo = (request: { versionId: string; baseVersionId: string }) => {
        void actions.restore(request).then((undone) => {
          if (undone.kind === 'restored') toast(m.docs.versionRestoreUndone, { description: ref });
          else if (undone.kind === 'refused') toast.error(m.docs.versionUndoFailed({ ref }), { description: docVersionRefusalText(undone.reason) });
          else toast.error(m.docs.versionUndoFailed({ ref }), { description: undone.kind === 'failed' ? failureDescription(undone.traceId) : DOC_VERSION_STILL_RESTORING });
        });
      };
      void actions.restore(input).then((outcome) => {
        settle(outcome, undo);
      });
    },
    [actions, settle, ref],
  );

  return useMemo((): DocScreenVersions => {
    const versionId = selectedId;
    return {
      open,
      onOpenChange: (next) => {
        setOpen(next);
        if (!next) {
          setSelectedId(null);
          setRestore(IDLE);
        }
      },
      readOnly,
      list: {
        state: list.status === 'pending' ? 'loading' : list.status === 'error' ? 'error' : 'ready',
        entries: list.data?.entries ?? [],
        selectedId,
        onSelect: (id) => {
          setSelectedId(id);
          setCompare('previous');
          setRestore(IDLE);
        },
        hasMore: list.data?.hasMore ?? false,
        loadingMore: list.data?.loadingMore ?? false,
        onLoadMore: () => {
          list.data?.loadMore();
        },
        onOpenConversation: (conversationId) => {
          openChat(conversationId);
        },
      },
      view:
        versionId === null
          ? null
          : {
              state: version.status === 'pending' ? 'loading' : version.status === 'error' ? 'error' : 'ready',
              detail: version.data ?? null,
              compare,
              onCompareChange: (next) => {
                setCompare(next);
                setRestore(IDLE);
              },
              restore,
              onRestoreVersion: () => {
                if (current !== null) run({ versionId, baseVersionId: current }, { kind: 'version' });
              },
              onRestoreHunk: (hunkId) => {
                if (current !== null) run({ versionId, baseVersionId: current, hunks: [hunkId] }, { kind: 'hunk', hunkId });
              },
              onBack: () => {
                setSelectedId(null);
                setRestore(IDLE);
              },
            },
    };
  }, [open, readOnly, list, selectedId, version, compare, restore, current, run, openChat]);
}
