import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { FilePenLineIcon, Undo2Icon } from 'lucide-react';

import { Badge } from '#components/badge';
import { Button } from '#components/button';
import { AppLink } from '#components/link';
import { docActionBadgeText, taskEditUndoLabel } from '#lib/chat';
import { docEditDetailText, docEditHeaderText, docEditStateText, docEditVerbText, docEditViewState } from '#lib/chat-doc-edits';
import type { ChatDocEditItem } from '#lib/domain';
import { focusRing } from '#lib/styles';

import { RefChip } from './ref-chip';

interface ChatDocEditProps {
  edit: ChatDocEditItem;
  /** The click on "Undo" is on its way: the card says "Undoing…". */
  undoing?: boolean;
  /** The error message of the last undo attempt. */
  error?: string;
  /** Without this function, the card is read-only: no button. */
  onUndo?: () => void;
  className?: string;
}

function ChatDocEdit({ edit, undoing = false, error, onUndo, className }: ChatDocEditProps) {
  const view = docEditViewState(edit, { undoing });
  const detail = docEditDetailText(edit, view.state);
  const settled = view.state === 'undone';
  const gone = edit.docState === 'gone';
  const showUndo = onUndo !== undefined && edit.undo === null && (view.canUndo || undoing);

  return (
    <section
      data-slot="chat-doc-edit"
      data-state={view.state}
      aria-label={docEditHeaderText(edit)}
      className={cn('flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3', className)}
    >
      <header className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant="agent">
            <FilePenLineIcon aria-hidden />
            {docActionBadgeText()}
          </Badge>
          <Badge variant="outline">{docEditStateText(view.state)}</Badge>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-sm text-muted-foreground">{docEditVerbText()}</span>{' '}
          {edit.docState === 'active' ? (
            <AppLink
              to={{ kind: 'doc', docId: edit.ref }}
              aria-label={m.chat.openItem({ ref: edit.ref, title: edit.title })}
              className={cn('inline-flex min-w-0 items-center gap-2 rounded-xs hover:underline', focusRing)}
            >
              <RefChip code={edit.ref} />
              <span className={cn('min-w-0 truncate text-sm font-bold', settled && 'text-muted-foreground')}>{edit.title}</span>
            </AppLink>
          ) : (
            <>
              <RefChip code={edit.ref} />
              {gone ? null : <span className="min-w-0 truncate text-sm font-bold text-muted-foreground">{edit.title}</span>}
            </>
          )}
        </div>
      </header>

      {detail === null ? null : <p className="text-sm text-pretty text-muted-foreground">{detail}</p>}

      {error === undefined ? null : (
        <p role="alert" className="text-xs text-pretty text-destructive">
          {error}
        </p>
      )}

      {!showUndo ? null : (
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

export { ChatDocEdit, type ChatDocEditProps };
