import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArchiveIcon, ArchiveRestoreIcon, Trash2Icon, Undo2Icon, type LucideIcon } from 'lucide-react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { docActionBadgeText, docActionGoneText, docActionText, taskEditStateText, taskEditUndoLabel, type ChatDocActionItem, type ChatDocActionKind } from '#lib/chat';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

interface ChatDocActionProps {
  action: ChatDocActionItem;
  /** Undoing now: the button is busy ("Undoing…"). */
  undoing?: boolean;
  /** The error message of the last undo attempt. */
  error?: string;
  /** Without this function, the card is read-only: no button. */
  onUndo?: () => void;
  className?: string;
}

const ACTION_ICON: Record<ChatDocActionKind, LucideIcon> = {
  archive: ArchiveIcon,
  delete: Trash2Icon,
  restore: ArchiveRestoreIcon,
  restore_from_trash: ArchiveRestoreIcon,
};

function ChatDocAction({ action, undoing = false, error, onUndo, className }: ChatDocActionProps) {
  const undone = action.state === 'undone';
  const gone = action.docState === 'gone';
  const stateText = taskEditStateText(action.state);
  const Icon = ACTION_ICON[action.action];
  const what = docActionText(action.action);

  return (
    <section
      data-slot="chat-doc-action"
      data-state={action.state}
      aria-label={`${what}: ${action.ref}`}
      className={cn('flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3', className)}
    >
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="agent">
            <Icon aria-hidden />
            {docActionBadgeText()}
          </Badge>
          {stateText === null ? null : <Badge variant="outline">{stateText}</Badge>}
        </div>
        <div className="flex min-w-0 items-center gap-2">
          {action.docState === 'active' ? (
            <AppLink
              to={{ kind: 'doc', docId: action.ref }}
              aria-label={m.chat.openItem({ ref: action.ref, title: action.title })}
              className={cn('inline-flex min-w-0 items-center gap-2 rounded-xs hover:underline', focusRing)}
            >
              <RefChip code={action.ref} />
              <span className={cn('min-w-0 truncate text-sm font-bold', undone && 'text-muted-foreground')}>{action.title}</span>
            </AppLink>
          ) : (
            <>
              <RefChip code={action.ref} />
              {gone ? null : <span className="min-w-0 truncate text-sm font-bold text-muted-foreground">{action.title}</span>}
            </>
          )}
        </div>
      </header>

      <p className={cn('text-sm text-muted-foreground', undone && 'opacity-60')}>{gone ? docActionGoneText() : what}</p>

      {error === undefined ? null : (
        <p role="alert" className="text-xs text-pretty text-destructive">
          {error}
        </p>
      )}

      {onUndo === undefined || undone || gone ? null : (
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

export { ChatDocAction, type ChatDocActionProps };
