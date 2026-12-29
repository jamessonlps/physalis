import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArrowUpDownIcon, FileTextIcon, FolderInputIcon, FolderPlusIcon, ListPlusIcon, Undo2Icon, type LucideIcon } from 'lucide-react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import {
  docActionBadgeText,
  structureActionLink,
  structureActionName,
  structureActionPlaceText,
  structureActionStateText,
  structureActionText,
  structureActionUndoable,
  taskEditUndoLabel,
  type ChatStructureActionItem,
  type ChatStructureActionKind,
} from '#lib/chat';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

interface ChatStructureActionProps {
  action: ChatStructureActionItem;
  /** Undoing now: the button is busy ("Undoing…"). */
  undoing?: boolean;
  /** The error message of the last undo attempt. */
  error?: string;
  /** Without this function, the card is read-only: no button. */
  onUndo?: () => void;
  className?: string;
}

const ACTION_ICON: Record<ChatStructureActionKind, LucideIcon> = {
  create_folder: FolderPlusIcon,
  create_list: ListPlusIcon,
  move_folder: FolderInputIcon,
  move_list: FolderInputIcon,
  move_doc: FileTextIcon,
  reorder_space: ArrowUpDownIcon,
};

function ChatStructureAction({ action, undoing = false, error, onUndo, className }: ChatStructureActionProps) {
  const undone = action.state === 'undone';
  const stateText = structureActionStateText(action);
  const Icon = ACTION_ICON[action.action];
  const what = structureActionText(action);
  const name = structureActionName(action);
  const place = structureActionPlaceText(action);
  const link = structureActionLink(action);
  const label = (
    <>
      {action.ref === null ? null : <RefChip code={action.ref} />}
      <span className={cn('min-w-0 truncate text-sm font-bold', (undone || link === null) && 'text-muted-foreground')}>{name}</span>
    </>
  );

  return (
    <section
      data-slot="chat-structure-action"
      data-state={action.state}
      aria-label={`${what}: ${name}`}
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
        <p className={cn('text-sm text-muted-foreground', undone && 'opacity-60')}>{what}</p>
        <div className="flex min-w-0 items-center gap-2">
          {link === null ? (
            label
          ) : (
            <AppLink to={link} aria-label={m.chat.openName({ name })} className={cn('inline-flex min-w-0 items-center gap-2 rounded-xs hover:underline', focusRing)}>
              {label}
            </AppLink>
          )}
        </div>
      </header>

      {place === null ? null : <p className={cn('text-xs text-pretty break-words text-muted-foreground', undone && 'opacity-60')}>{place}</p>}

      {error === undefined ? null : (
        <p role="alert" className="text-xs text-pretty text-destructive">
          {error}
        </p>
      )}

      {onUndo === undefined || !structureActionUndoable(action) ? null : (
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

export { ChatStructureAction, type ChatStructureActionProps };
