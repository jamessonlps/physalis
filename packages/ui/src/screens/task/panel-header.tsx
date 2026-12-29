import { m } from '@physalis/i18n';
import {
  ArchiveIcon,
  ArrowUpFromLineIcon,
  FolderInputIcon,
  GitBranchPlusIcon,
  LinkIcon,
  MoreHorizontalIcon,
  Trash2Icon,
  UserRoundPenIcon,
  XIcon,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Kbd } from '#components/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '#components/tooltip';
import { DeleteTaskDialog } from '#domain/delete-task-dialog';
import { FavoriteToggle } from '#domain/favorite-toggle';
import { RefChip } from '#domain/ref-chip';
import type { PathSegment, TaskDetail } from '#lib/domain';
import { Breadcrumb } from '#patterns/breadcrumb';

export function PanelHeader({
  task,
  path,
  onClose,
  onCopyRef,
  onCopyLink,
  onSimulateConflict,
  onToggleFavorite,
  onMove,
  onReparent,
  onArchive,
  onDeleteTask,
  defaultDeleteOpen = false,
}: {
  task: TaskDetail | null;
  path: PathSegment[];
  onMove?: (() => void) | undefined;
  onReparent?: ((mode: 'attach' | 'promote') => void) | undefined;
  onArchive?: (() => void) | undefined;
  onDeleteTask?: ((taskId: string) => void) | undefined;
  defaultDeleteOpen?: boolean | undefined;
  onClose: () => void;
  onCopyRef?: ((ref: string) => void) | undefined;
  onCopyLink?: (() => void) | undefined;
  onSimulateConflict?: (() => void) | undefined;
  onToggleFavorite?: ((favorite: boolean) => void) | undefined;
}) {
  const [deleting, setDeleting] = useState(defaultDeleteOpen);
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
      {task ? <RefChip code={task.ref} size="md" {...(onCopyRef ? { onCopy: onCopyRef } : {})} /> : null}
      <Breadcrumb
        label={m.tasks.taskLocation}
        className="flex-1"
        items={path.map((segment) =>
          segment.kind === 'list'
            ? { label: segment.name, to: { kind: 'list', listId: segment.id } }
            : { label: segment.name },
        )}
      />
      {task && onToggleFavorite ? (
        <FavoriteToggle favorite={task.favorite} subject={task.ref} onChange={onToggleFavorite} />
      ) : null}
      {task && onCopyLink ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={m.tasks.copyTaskLink} onClick={onCopyLink}>
              <LinkIcon />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{m.tasks.copyLink}</TooltipContent>
        </Tooltip>
      ) : null}
      {task && (onSimulateConflict || onMove || onReparent || onArchive || onDeleteTask) ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={m.tasks.moreActions}>
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-64">
            {onMove || onReparent || onArchive ? (
              <>
                <DropdownMenuLabel>{m.tasks.organize}</DropdownMenuLabel>
                {onMove ? (
                  <DropdownMenuItem onSelect={onMove}>
                    <FolderInputIcon />
                    {m.tasks.moveToList}
                  </DropdownMenuItem>
                ) : null}
                {onReparent && task.parent === null ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      onReparent('attach');
                    }}
                  >
                    <GitBranchPlusIcon />
                    {m.tasks.makeSubtask}
                  </DropdownMenuItem>
                ) : null}
                {onReparent && task.parent !== null ? (
                  <DropdownMenuItem
                    onSelect={() => {
                      onReparent('promote');
                    }}
                  >
                    <ArrowUpFromLineIcon />
                    {m.tasks.promote}
                  </DropdownMenuItem>
                ) : null}
                {onArchive ? (
                  <DropdownMenuItem onSelect={onArchive}>
                    <ArchiveIcon />
                    {m.tasks.archive}
                  </DropdownMenuItem>
                ) : null}
                {onSimulateConflict ? <DropdownMenuSeparator /> : null}
              </>
            ) : null}
            {onSimulateConflict ? (
              <>
                <DropdownMenuLabel>{m.tasks.prototype}</DropdownMenuLabel>
                <DropdownMenuItem onSelect={onSimulateConflict}>
                  <UserRoundPenIcon />
                  {m.tasks.simulateAgentEdit}
                </DropdownMenuItem>
              </>
            ) : null}
            {onDeleteTask ? (
              <>
                {onSimulateConflict || onMove || onReparent || onArchive ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => {
                    setDeleting(true);
                  }}
                >
                  <Trash2Icon />
                  {m.tasks.delete}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {task && onDeleteTask ? (
        <DeleteTaskDialog
          task={deleting ? { id: task.id, ref: task.ref, subtaskCount: task.subtasks.total } : null}
          onOpenChange={setDeleting}
          onConfirm={(taskId) => {
            setDeleting(false);
            onDeleteTask(taskId);
          }}
        />
      ) : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={m.tasks.closePanel} onClick={onClose}>
            <XIcon />
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {m.tasks.close} <Kbd>{m.tasks.keyEsc}</Kbd>
        </TooltipContent>
      </Tooltip>
    </header>
  );
}
