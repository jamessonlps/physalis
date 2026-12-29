import { m } from '@physalis/i18n';
import {
  answerSavedMarkdown,
  SaveAnswerDialog,
  toast,
  type ChatMessageData,
  type HierarchyTarget,
  type SaveAnswerKind,
} from '@physalis/ui';
import { useParams } from '@tanstack/react-router';
import { useCallback, useState, type ReactNode } from 'react';

import { saveTitleFor } from '../api/presenters/chat-save-title';
import { useDocActions, useHierarchy, useListOptions, useTaskMutations } from '../data/hooks';
import { useDocWrites } from './use-doc-navigation';
import { useTaskNavigation } from './use-task-navigation';

interface Draft {
  kind: SaveAnswerKind;
  message: ChatMessageData;
  question: string;
  key: number;
}

const NOT_FOUND = m.chat.saveListGone;
const FAILED = m.common.nothingChangedTryAgain;

export function useChatSave(): { open: (kind: SaveAnswerKind, message: ChatMessageData, question: string) => void; dialog: ReactNode } {
  const hierarchy = useHierarchy();
  const lists = useListOptions();
  const { listId } = useParams({ strict: false });
  const docs = useDocActions();
  const tasks = useTaskMutations();
  const { openDoc } = useDocWrites();
  const { openTask } = useTaskNavigation();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = useCallback((kind: SaveAnswerKind, message: ChatMessageData, question: string) => {
    setDraft((current) => ({ kind, message, question, key: (current?.key ?? 0) + 1 }));
    setPending(false);
    setError(null);
  }, []);

  function save(current: Draft, request: { title: string; target: HierarchyTarget }) {
    const contentMd = answerSavedMarkdown(current.message.markdown, current.message.citations);
    const { title, target } = request;
    setPending(true);
    setError(null);
    const failed = (reason: 'not-found' | 'failed') => {
      setPending(false);
      setError(reason === 'not-found' ? NOT_FOUND : FAILED);
    };
    if (current.kind === 'doc') {
      void docs.create(target, { title, contentMd }).then((created) => {
        if (!created.ok) {
          failed(created.reason);
          return;
        }
        setPending(false);
        setDraft(null);
        toast.success(m.chat.docCreated, {
          description: `${created.id} ${title}`,
          action: {
            label: m.chat.open,
            onClick: () => {
              openDoc(created.id);
            },
          },
        });
      });
      return;
    }
    void tasks.create({ listId: target.id, title, descriptionMd: contentMd }).then((created) => {
      if (!created.ok) {
        failed(created.reason);
        return;
      }
      setPending(false);
      setDraft(null);
      toast.success(m.chat.taskCreated, {
        description: `${created.ref} ${title}`,
        action: {
          label: m.chat.open,
          onClick: () => {
            openTask(created.ref);
          },
        },
      });
    });
  }

  let dialog: ReactNode = null;
  if (draft !== null) {
    const listTarget = listId ?? (draft.kind === 'task' ? lists[0]?.id : undefined);
    dialog = (
      <SaveAnswerDialog
        key={draft.key}
        open
        onOpenChange={(next) => {
          if (!next && !pending) setDraft(null);
        }}
        kind={draft.kind}
        spaces={hierarchy.data ?? []}
        defaultTitle={saveTitleFor(draft.message.markdown, draft.question)}
        defaultTarget={listTarget === undefined ? null : { kind: 'list', id: listTarget }}
        pending={pending}
        error={error}
        onSave={(request) => {
          save(draft, request);
        }}
      />
    );
  }
  return { open, dialog };
}
