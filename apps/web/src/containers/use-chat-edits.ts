import { toast } from '@physalis/ui';
import { useCallback, useRef, useState } from 'react';

import { undoDocActionFailureText, undoDocEditFailureText, undoEditFailureText, undoStructureActionFailureText } from '../api/presenters/chat-edits';
import type { ChatActions } from '../data/hook-types';
import { failureDescription } from './use-task-actions';

type UndoCardResult<Reason extends string> = { ok: true; notice: string | null } | { ok: false; reason: Reason } | { ok: false; reason: 'failed'; traceId: string | null };

function errorTextOf<Reason extends string>(result: Exclude<UndoCardResult<Reason>, { ok: true }>, text: (failure: { reason: Reason }) => string): string {
  if ('traceId' in result) return failureDescription(result.traceId);
  return text({ reason: result.reason });
}

function useUndoCards<Reason extends string>(
  conversationId: string | null,
  run: (conversationId: string, messageId: string, id: string) => Promise<UndoCardResult<Reason>>,
  text: (failure: { reason: Reason }) => string,
) {
  const [undoing, setUndoing] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const busy = useRef(false);

  const undo = useCallback(
    (messageId: string, id: string) => {
      if (conversationId === null || busy.current) return;
      busy.current = true;
      setUndoing(id);
      setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
      void run(conversationId, messageId, id).then((result) => {
        busy.current = false;
        setUndoing(null);
        if (result.ok) {
          if (result.notice !== null) toast(result.notice);
          return;
        }
        setErrors((current) => ({ ...current, [id]: errorTextOf(result, text) }));
      });
    },
    [conversationId, run, text],
  );

  return { undoing, errors, undo };
}

export function useChatEdits(conversationId: string | null, actions: Pick<ChatActions, 'undoEdit'>) {
  return useUndoCards<'changed-after' | 'not-found'>(conversationId, actions.undoEdit, undoEditFailureText);
}

export function useChatDocActions(conversationId: string | null, actions: Pick<ChatActions, 'undoDocAction'>) {
  return useUndoCards<'changed-after' | 'not-found'>(conversationId, actions.undoDocAction, undoDocActionFailureText);
}

export function useChatStructureActions(conversationId: string | null, actions: Pick<ChatActions, 'undoStructureAction'>) {
  return useUndoCards<'changed-after' | 'not-found'>(conversationId, actions.undoStructureAction, undoStructureActionFailureText);
}

export function useChatDocEdits(conversationId: string | null, actions: Pick<ChatActions, 'undoDocEdit'>) {
  return useUndoCards<'changed-after' | 'not-applied' | 'already-undone' | 'not-found'>(conversationId, actions.undoDocEdit, undoDocEditFailureText);
}
