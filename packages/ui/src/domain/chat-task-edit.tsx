import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { PencilLineIcon, Undo2Icon } from 'lucide-react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import {
  taskEditBadgeText,
  taskEditChangeText,
  taskEditStateText,
  taskEditUndoLabel,
  taskEditValueText,
  type ChatTaskEditItem,
} from '#lib/chat';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

interface ChatTaskEditProps {
  edit: ChatTaskEditItem;
  /** Undoing now: the button is busy ("Undoing…"). */
  undoing?: boolean;
  /** The error message of the last undo attempt. */
  error?: string;
  /** Without this function, the card is read-only: no button. */
  onUndo?: () => void;
  className?: string;
}

function ChatTaskEdit({ edit, undoing = false, error, onUndo, className }: ChatTaskEditProps) {
  const undone = edit.state === 'undone';
  const stateText = taskEditStateText(edit.state);

  return (
    <section
      data-slot="chat-task-edit"
      data-state={edit.state}
      aria-label={m.chat.editOf({ ref: edit.ref })}
      className={cn('flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3', className)}
    >
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="agent">
            <PencilLineIcon aria-hidden />
            {taskEditBadgeText()}
          </Badge>
          {stateText === null ? null : <Badge variant="outline">{stateText}</Badge>}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <AppLink to={{ kind: 'task', ref: edit.ref }} aria-label={m.chat.openItem({ ref: edit.ref, title: edit.title })} className={cn('shrink-0 rounded-xs', focusRing)}>
            <RefChip code={edit.ref} />
          </AppLink>
          <h3 className={cn('min-w-0 truncate text-sm font-bold', undone && 'text-muted-foreground')}>{edit.title}</h3>
        </div>
      </header>

      <ul aria-label={m.chat.changes} className={cn('flex flex-col gap-1', undone && 'opacity-60')}>
        {edit.changes.map((change) => (
          <li key={change.field} aria-label={taskEditChangeText(change)} className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
            <span aria-hidden className="font-semibold text-muted-foreground">
              {change.label}:
            </span>
            <span aria-hidden className="text-muted-foreground line-through decoration-muted-foreground/50">
              {taskEditValueText(change.before)}
            </span>
            <span aria-hidden className="text-muted-foreground">
              →
            </span>
            <span aria-hidden className={cn('min-w-0 text-pretty', undone ? 'text-muted-foreground' : 'font-normal')}>
              {taskEditValueText(change.after)}
            </span>
          </li>
        ))}
      </ul>

      {error === undefined ? null : (
        <p role="alert" className="text-xs text-pretty text-destructive">
          {error}
        </p>
      )}

      {onUndo === undefined || undone ? null : (
        <div className="flex items-center gap-2">
          <Button size="sm" variant="outline" loading={undoing} onClick={onUndo}>
            {undoing ? null : <Undo2Icon />}
            {taskEditUndoLabel(undoing)}
          </Button>
        </div>
      )}
    </section>
  );
}

export { ChatTaskEdit, type ChatTaskEditProps };
