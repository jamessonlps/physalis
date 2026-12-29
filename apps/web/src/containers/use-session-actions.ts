import { m } from '@physalis/i18n';
import { toast, type UndoImportState } from '@physalis/ui';
import { useCallback, useState } from 'react';

import { UNDO_DOC_TEXT_SOON } from '../api/presenters/undo';
import { useSessionMutations } from '../data/hooks';

function traceNote(traceId: string | null): string {
  return traceId === null ? '' : ` ${m.common.traceId({ traceId })}`;
}

export function useSessionUndo(sessionId: string | null) {
  const { previewUndo, undo } = useSessionMutations();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<UndoImportState>('ready');

  const loadPreview = useCallback(() => {
    if (sessionId === null) return;
    setState('loading');
    void previewUndo(sessionId).then((result) => {
      setState(result.ok ? 'ready' : 'error');
    });
  }, [previewUndo, sessionId]);

  const onOpenChange = useCallback(
    (next: boolean) => {
      setOpen(next);
      if (next) loadPreview();
      else setState('ready');
    },
    [loadPreview],
  );

  const confirm = useCallback(() => {
    if (sessionId === null) return;
    setState('applying');
    void undo(sessionId).then((result) => {
      setState('ready');
      if (result.ok) {
        setOpen(false);
        const done = result.changed === 0 ? m.connections.undoneNothing : m.connections.undoneTasks({ count: result.changed });
        const kept = result.kept === 0 ? '' : ` ${m.connections.undoneKept({ count: result.kept })}`;
        const docText = result.docTextSoon ? ` ${UNDO_DOC_TEXT_SOON}` : '';
        toast.success(m.connections.periodUndone, { description: `${done}${kept}${docText}` });
        return;
      }
      setOpen(false);
      if (result.reason === 'not-found') {
        toast.error(m.connections.periodGoneTitle, { description: m.connections.periodGoneDescription });
        return;
      }
      toast.error(m.connections.undoUnsureTitle, {
        description: `${m.connections.undoUnsureDescription}${traceNote(result.traceId)}`,
      });
    });
  }, [undo, sessionId]);

  return { open, state, onOpenChange, confirm, retry: loadPreview };
}
