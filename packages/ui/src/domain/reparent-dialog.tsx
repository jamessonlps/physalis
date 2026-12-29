import { CheckIcon } from 'lucide-react';
import { useState } from 'react';
import { m } from '@physalis/i18n';

import { cn } from 'cn';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/dialog';
import { RichMessage } from '#components/rich-message';
import { Skeleton } from '#components/skeleton';
import type { ParentCandidate } from '#lib/domain';

import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface ReparentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** attach: make it a subtask of another task; promote: take it off the parent task and return it to the list. */
  mode: 'attach' | 'promote';
  task: { ref: string; title: string; subtaskCount: number };
  /** Current parent task, to promote. */
  parent?: { ref: string; title: string } | null;
  /** Tasks in the same list that can (or cannot) become the parent task. */
  candidates?: ParentCandidate[];
  /**
   * The search is on the server: it reports each change of the field (including the empty text) and shows `candidates`
   * as they come. Without this prop, the dialog filters on the client.
   */
  onQueryChange?: (query: string) => void;
  /** The candidates for the current text have not arrived yet. */
  loading?: boolean;
  /** There are more candidates beyond those shown: "Load more tasks" appears after them. */
  hasMore?: boolean;
  /** Next page in progress. */
  loadingMore?: boolean;
  /** The next page did not load; the ones already here stay valid. */
  loadMoreError?: boolean;
  onLoadMore?: () => void;
  pending?: boolean;
  /** Why the last attempt did not happen. */
  error?: string | null;
  onAttach?: (parentRef: string) => void;
  onPromote?: () => void;
  /** Parent task chosen on mount (for stories). */
  defaultParentRef?: string;
}

function ReparentDialog({
  open,
  onOpenChange,
  mode,
  task,
  parent = null,
  candidates = [],
  onQueryChange,
  loading = false,
  hasMore = false,
  loadingMore = false,
  loadMoreError = false,
  onLoadMore,
  pending = false,
  error = null,
  onAttach,
  onPromote,
  defaultParentRef,
}: ReparentDialogProps) {
  const [picked, setPicked] = useState<ParentCandidate | null>(candidates.find((candidate) => candidate.ref === defaultParentRef) ?? null);
  const serverSearch = onQueryChange !== undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === 'attach' ? m.organize.makeSubtaskTitle({ ref: task.ref }) : m.organize.promoteTitle({ ref: task.ref })}</DialogTitle>
          <DialogDescription>
            {mode === 'attach'
              ? m.organize.chooseParent
              : m.organize.promoteDescription({ ref: task.ref, parent: parent ? parent.ref : null })}
          </DialogDescription>
        </DialogHeader>

        {mode === 'attach' ? (
          <div className="flex flex-col gap-2">
            {task.subtaskCount > 0 ? (
              <p role="status" className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-sm">
                {m.organize.hasSubtasks({ ref: task.ref, count: task.subtaskCount })}
              </p>
            ) : null}
            <Command label={m.organize.parentTask} shouldFilter={!serverSearch} className="rounded-md border border-border">
              <CommandInput placeholder={m.organize.searchByRefOrTitle} {...(onQueryChange ? { onValueChange: onQueryChange } : {})} />
              <CommandList className="max-h-60" aria-busy={loading}>
                {loading && candidates.length === 0 ? (
                  <div className="flex flex-col gap-2 p-2">
                    {Array.from({ length: 4 }, (_, index) => (
                      <div key={index} className="flex items-center gap-2">
                        <Skeleton className="h-4 w-14" />
                        <Skeleton className="h-4 flex-1" />
                      </div>
                    ))}
                    <span role="status" className="sr-only">
                      {m.organize.loadingTasks}
                    </span>
                  </div>
                ) : null}
                {loading ? null : <CommandEmpty>{m.organize.noCandidate}</CommandEmpty>}
                <CommandGroup>
                  {candidates.map((candidate) => (
                    <CommandItem
                      key={candidate.ref}
                      value={`${candidate.ref} ${candidate.title}`}
                      disabled={candidate.blockedReason !== null || task.subtaskCount > 0}
                      className="flex-col items-stretch gap-0.5"
                      onSelect={() => {
                        setPicked(candidate);
                      }}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <RefChip code={candidate.ref} />
                        <span className="min-w-0 flex-1 truncate">{candidate.title}</span>
                        <StatusBadge status={candidate.status} variant="inline" iconOnly />
                        <CheckIcon aria-hidden className={cn('size-4 shrink-0 text-primary', picked?.ref === candidate.ref ? 'opacity-100' : 'opacity-0')} />
                      </span>
                      {candidate.blockedReason ? (
                        <span className="pl-1 text-xs text-muted-foreground">{candidate.blockedReason}</span>
                      ) : null}
                    </CommandItem>
                  ))}
                </CommandGroup>
                {hasMore || loadMoreError ? (
                  <div className="flex flex-col items-start gap-2 p-2">
                    {loadMoreError ? (
                      <>
                        <p role="alert" className="text-sm text-muted-foreground">
                          {m.organize.nextNotLoaded}
                        </p>
                        {onLoadMore ? (
                          <Button size="sm" variant="outline" onClick={onLoadMore}>
                            {m.common.tryAgain}
                          </Button>
                        ) : null}
                      </>
                    ) : (
                      <Button size="sm" variant="outline" loading={loadingMore} disabled={!onLoadMore} onClick={onLoadMore}>
                        {loadingMore ? m.common.loading : m.organize.loadMoreTasks}
                      </Button>
                    )}
                  </div>
                ) : null}
              </CommandList>
            </Command>
            {picked ? (
              <p className="text-sm">
                <RichMessage
                  text={m.organize.willBecomeSubtask}
                  marks={{ child: () => <span className="font-semibold">{task.ref}</span>, parent: () => <span className="font-semibold">{picked.ref}</span> }}
                />
              </p>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/8 px-3 py-2 text-sm">
            <span className="font-semibold">{m.organize.nothingWasChanged}</span> {error}
          </p>
        ) : null}

        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {m.common.cancel}
          </Button>
          {mode === 'attach' ? (
            <Button
              loading={pending}
              disabled={!picked || picked.blockedReason !== null || task.subtaskCount > 0}
              onClick={() => {
                if (picked) onAttach?.(picked.ref);
              }}
            >
              {m.organize.makeSubtask}
            </Button>
          ) : (
            <Button loading={pending} onClick={onPromote}>
              {m.organize.promote}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export { ReparentDialog, type ReparentDialogProps };
