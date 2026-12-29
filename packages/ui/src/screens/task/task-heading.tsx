import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { GitBranchIcon } from 'lucide-react';

import { BlockedMark } from '#domain/blocked-mark';
import { RefChip } from '#domain/ref-chip';
import type { RevisionConflict, TaskDetail, TaskPatch } from '#lib/domain';
import { formatList } from '#lib/format';
import { focusRing } from '#lib/styles';
import { openBlockers } from '#lib/workspace';
import { Callout } from '#patterns/callout';

import { ConflictNotice, type ConflictChoice } from './conflict-notice';
import { EditableTitle } from './editable-title';

export interface TaskHeadingProps {
  task: TaskDetail;
  conflict: RevisionConflict | null;
  onResolveConflict?: ((choice: ConflictChoice) => void) | undefined;
  onOpenTask?: ((ref: string) => void) | undefined;
  onChange?: ((patch: TaskPatch, baseRevision: number) => void) | undefined;
}

export function TaskHeading({ task, conflict, onResolveConflict, onOpenTask, onChange }: TaskHeadingProps) {
  return (
    <div>
      {conflict ? <ConflictNotice conflict={conflict} onResolve={onResolveConflict} /> : null}
      {task.parent ? (
        <p className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <GitBranchIcon aria-hidden className="size-3.5" />
          {m.tasks.subtaskOf}
          <button
            type="button"
            disabled={!onOpenTask}
            onClick={() => {
              if (task.parent) onOpenTask?.(task.parent.ref);
            }}
            className={cn(
              'inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-xs font-semibold text-foreground hover:underline',
              focusRing,
            )}
          >
            <RefChip code={task.parent.ref} />
            <span className="truncate">{task.parent.title}</span>
          </button>
        </p>
      ) : null}
      <EditableTitle
        key={task.id}
        title={task.title}
        revision={task.revision}
        onRename={
          onChange
            ? (title, baseRevision) => {
                onChange({ title }, baseRevision);
              }
            : undefined
        }
      />
      {task.blockedBy > 0 ? (
        <Callout
          tone="warning"
          className="mt-3"
          title={
            <span className="inline-flex items-center gap-2">
              <BlockedMark count={task.blockedBy} />
              {m.tasks.blockedTitle}
            </span>
          }
        >
          {m.tasks.waitingOn({
            list: formatList(openBlockers(task.dependencies).map((item) => item.task.ref)),
            count: openBlockers(task.dependencies).length,
          })}
        </Callout>
      ) : null}
    </div>
  );
}
