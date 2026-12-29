import { m } from '@physalis/i18n';
import { Button } from '#components/button';
import { actorLabel } from '#domain/actor-avatar';
import type { RevisionConflict } from '#lib/domain';
import { formatList, formatTime } from '#lib/format';
import { Callout } from '#patterns/callout';

export type ConflictChoice = 'keep-theirs' | 'reapply';

export function ConflictNotice({
  conflict,
  onResolve,
}: {
  conflict: RevisionConflict;
  onResolve?: ((choice: ConflictChoice) => void) | undefined;
}) {
  return (
    <Callout
      tone="warning"
      role="alert"
      className="mb-5"
      title={m.tasks.conflictTitle}
      actions={
        onResolve ? (
          <>
            <Button
              size="sm"
              onClick={() => {
                onResolve('reapply');
              }}
            >
              {m.tasks.applyMine}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                onResolve('keep-theirs');
              }}
            >
              {m.tasks.keepCurrent}
            </Button>
          </>
        ) : null
      }
    >
      {m.tasks.conflictBody({
        actor:
          conflict.actor.kind === 'agent' ? m.tasks.agentName({ name: actorLabel(conflict.actor) }) : actorLabel(conflict.actor),
        theirs: formatList(conflict.theirChanges),
        time: formatTime(conflict.at),
        yours: formatList(conflict.yourChanges),
      })}
    </Callout>
  );
}
