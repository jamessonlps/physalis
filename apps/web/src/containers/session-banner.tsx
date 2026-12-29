import { AgentSessionBanner, UndoImportPreview } from '@physalis/ui';

import { useAgentSession, useClock, useSessionConnectionId, useSessionMutations } from '../data/hooks';
import { useSessionUndo } from './use-session-actions';

export function SessionBannerContainer() {
  const { session, hidden, undoItems, undone } = useAgentSession();
  const { now } = useClock();
  const { hide } = useSessionMutations();
  const undo = useSessionUndo(session?.id ?? null);
  const connectionId = useSessionConnectionId(session?.id ?? '');

  if (!session || hidden) return null;

  return (
    <>
      <AgentSessionBanner
        session={session}
        connectionId={connectionId.data ?? null}
        now={now}
        {...(undone
          ? {}
          : {
              onUndoImport: () => {
                undo.onOpenChange(true);
              },
            })}
        onDismiss={hide}
      />
      <UndoImportPreview
        open={undo.open}
        onOpenChange={undo.onOpenChange}
        state={undo.state}
        agent={session.agent}
        items={undoItems}
        onConfirm={undo.confirm}
        onRetry={undo.retry}
      />
    </>
  );
}
