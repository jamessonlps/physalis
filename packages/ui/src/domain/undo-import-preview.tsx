import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { AlarmClockOffIcon, ArchiveIcon, FolderInputIcon, HistoryIcon, MessageSquareXIcon, PencilLineIcon, ShieldCheckIcon, TriangleAlertIcon, type LucideIcon } from 'lucide-react';

import { Button } from '#components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';
import { ScrollArea } from '#components/scroll-area';
import { Skeleton } from '#components/skeleton';
import type { Actor, UndoEffect, UndoImportItem, UndoItemKind } from '#lib/domain';
import { UNDO_GROUP_ORDER, undoGroupOf, type UndoGroupKey } from '#lib/undo-groups';

import { EmptyState } from './empty-state';
import { RefChip } from './ref-chip';

interface Group {
  label: string;
  icon: LucideIcon;
  tone: string;
}

const GROUPS: Record<UndoGroupKey, Group> = {
  'task-archive': { label: m.connections.groupTaskArchive, icon: ArchiveIcon, tone: 'text-foreground' },
  'task-restore': { label: m.connections.groupTaskRestore, icon: HistoryIcon, tone: 'text-foreground' },
  'task-preserve': { label: m.connections.groupTaskPreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'task-reminder-past': { label: m.connections.groupTaskReminderPast, icon: AlarmClockOffIcon, tone: 'text-muted-foreground' },
  'task-conflict': { label: m.connections.groupTaskConflict, icon: TriangleAlertIcon, tone: 'text-warning' },
  comment: { label: m.connections.groupComment, icon: MessageSquareXIcon, tone: 'text-foreground' },
  'doc-archive': { label: m.connections.groupDocArchive, icon: ArchiveIcon, tone: 'text-foreground' },
  'doc-preserve': { label: m.connections.groupDocPreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'doc-lifecycle-undo': { label: m.connections.groupDocLifecycleUndo, icon: HistoryIcon, tone: 'text-foreground' },
  'doc-lifecycle-preserve': { label: m.connections.groupDocLifecyclePreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'doc-text-restore': { label: m.connections.groupDocTextRestore, icon: HistoryIcon, tone: 'text-foreground' },
  'doc-text-preserve': { label: m.connections.groupDocTextPreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'container-archive': { label: m.connections.groupContainerArchive, icon: ArchiveIcon, tone: 'text-foreground' },
  'container-preserve': { label: m.connections.groupContainerPreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'rename-restore': { label: m.connections.groupRenameRestore, icon: PencilLineIcon, tone: 'text-foreground' },
  'rename-preserve': { label: m.connections.groupRenamePreserve, icon: ShieldCheckIcon, tone: 'text-success' },
  'move-restore': { label: m.connections.groupMoveRestore, icon: FolderInputIcon, tone: 'text-foreground' },
  'move-preserve': { label: m.connections.groupMovePreserve, icon: ShieldCheckIcon, tone: 'text-success' },
};

const CONTAINER_NOUN: Record<Exclude<UndoItemKind, 'task' | 'comment' | 'doc'>, string> = { space: m.connections.itemSpace, folder: m.connections.itemFolder, list: m.connections.itemList };

function ItemMark({ item }: { item: UndoImportItem }) {
  const kind = item.kind ?? 'task';
  if (kind === 'task' || kind === 'comment' || kind === 'doc') return <RefChip code={item.ref} />;
  return <span className="shrink-0 text-xs font-semibold text-muted-foreground">{CONTAINER_NOUN[kind]}</span>;
}

const UNDOABLE: readonly UndoEffect[] = ['archive', 'restore', 'delete'];

export type UndoImportState = 'loading' | 'ready' | 'applying' | 'error';

interface UndoImportPreviewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: UndoImportState;
  agent: Actor;
  items: UndoImportItem[];
  onConfirm: () => void;
  onRetry?: () => void;
}

function UndoImportPreview({ open, onOpenChange, state, agent, items, onConfirm, onRetry }: UndoImportPreviewProps) {
  const undoable = items.filter((item) => UNDOABLE.includes(item.effect)).length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl gap-0 p-0">
        <DialogHeader className="border-b border-border px-5 pt-5 pb-4">
          <DialogTitle>{m.connections.undoTitle({ agent: agent.name })}</DialogTitle>
          <DialogDescription>{m.connections.undoDescription}</DialogDescription>
        </DialogHeader>

        {state === 'loading' ? (
          <div className="flex flex-col gap-3 px-5 py-5" aria-busy>
            {Array.from({ length: 5 }, (_, index) => (
              <div key={index} className="flex items-center gap-3">
                <Skeleton className="h-4 w-16" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))}
            <span className="sr-only">{m.connections.previewLoading}</span>
          </div>
        ) : null}

        {state === 'error' ? (
          <EmptyState
            size="sm"
            kind="error"
            title={m.connections.previewErrorTitle}
            description={m.connections.previewErrorDescription}
            action={
              onRetry ? (
                <Button variant="outline" size="sm" onClick={onRetry}>
                  {m.common.tryAgain}
                </Button>
              ) : null
            }
          />
        ) : null}

        {(state === 'ready' || state === 'applying') && items.length === 0 ? (
          <EmptyState
            size="sm"
            kind="done"
            title={m.connections.nothingToUndoTitle}
            description={m.connections.nothingToUndoDescription}
          />
        ) : null}

        {(state === 'ready' || state === 'applying') && items.length > 0 ? (
          <ScrollArea className="max-h-96" viewportClassName="max-h-96">
            <div className="flex flex-col gap-5 px-5 py-4">
              {UNDO_GROUP_ORDER.map((key) => {
                const { label, icon: Icon, tone } = GROUPS[key];
                const group = items.filter((item) => undoGroupOf(item) === key);
                if (group.length === 0) return null;
                return (
                  <section key={key} aria-label={label}>
                    <h3 className={cn('mb-1.5 flex items-center gap-2 text-sm font-bold', tone)}>
                      <Icon aria-hidden className="size-4" />
                      {label}
                      <span className="font-normal text-muted-foreground tabular-nums">{group.length}</span>
                    </h3>
                    <ul className="flex flex-col border-t border-border">
                      {group.map((item, index) => (
                        <li key={`${item.ref}-${String(index)}`} className="flex flex-col gap-0.5 border-b border-border py-2 sm:flex-row sm:items-center sm:gap-3">
                          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <span className="flex min-w-0 items-center gap-2">
                              <ItemMark item={item} />
                              <span className="truncate text-sm font-semibold">{item.title}</span>
                            </span>
                            {item.note ? <span className="text-xs text-pretty text-muted-foreground">{item.note}</span> : null}
                          </span>
                          <span className="text-xs text-muted-foreground sm:max-w-56 sm:text-right">{item.detail}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          </ScrollArea>
        ) : null}

        <DialogFooter className="border-t border-border px-5 py-3">
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {m.common.cancel}
          </Button>
          <Button
            variant="destructive"
            disabled={state !== 'ready' && state !== 'applying' ? true : undoable === 0}
            loading={state === 'applying'}
            onClick={onConfirm}
          >
            {undoable === 0 ? m.common.undo : m.connections.undoItems({ count: undoable })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { UndoImportPreview, type UndoImportPreviewProps };
