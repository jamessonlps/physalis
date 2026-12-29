import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { LinkIcon, LoaderCircleIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { DEPENDENCY_KIND_LABEL, DEPENDENCY_KINDS, type DependencyKind, type TaskDependency, type TaskLinkTarget } from '#lib/domain';
import { fieldFocus } from '#lib/styles';
import { canLink } from '#lib/workspace';

import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface DependencySearch {
  onQueryChange: (query: string) => void;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  hasMore?: boolean;
}

interface DependencyPickerProps {
  /** Tasks that can be linked, with the place where they are; the search is by title or ref. */
  candidates: TaskLinkTarget[];
  /** Ref of the open task, which cannot link to itself. */
  ownRef: string;
  /** Links the task already has, to refuse repeats and the opposite direction. */
  existing: TaskDependency[];
  onAdd: (kind: DependencyKind, ref: string) => void;
  /** Own trigger (receives asChild); without it, the "Add link" button. */
  children?: ReactNode;
  defaultKind?: DependencyKind;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  /** Term typed on mount (for stories). */
  defaultQuery?: string;
  /** Server search; without it, the picker filters `candidates` on the client. */
  search?: DependencySearch;
}

function DependencyPicker({
  candidates,
  ownRef,
  existing,
  onAdd,
  children,
  defaultKind = 'blocked-by',
  defaultOpen = false,
  defaultQuery = '',
  search,
}: DependencyPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [kind, setKind] = useState<DependencyKind>(defaultKind);
  const [query, setQuery] = useState(defaultQuery);
  const loading = search?.loading ?? false;
  const failed = search?.error ?? false;

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next && search) {
      setQuery('');
      search.onQueryChange('');
    }
  }

  function changeQuery(next: string) {
    setQuery(next);
    search?.onQueryChange(next);
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>
        {children ?? (
          <Button variant="outline" size="xs">
            <LinkIcon />
            {m.tasks.addLink}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <div role="radiogroup" aria-label={m.tasks.linkKind} className="flex gap-1 border-b border-border p-1.5">
          {DEPENDENCY_KINDS.map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={kind === option}
              onClick={() => {
                setKind(option);
              }}
              className={cn(
                'h-7 flex-1 cursor-pointer rounded-md px-2 text-xs font-semibold whitespace-nowrap transition-colors duration-fast',
                kind === option ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent hover:text-accent-foreground',
                fieldFocus,
              )}
            >
              {DEPENDENCY_KIND_LABEL[option]}
            </button>
          ))}
        </div>
        <Command label={m.tasks.taskToLink} shouldFilter={search === undefined}>
          <CommandInput placeholder={m.tasks.searchByTitleOrRef} value={query} onValueChange={changeQuery} />
          <CommandList aria-busy={loading}>
            {loading ? (
              <div role="status" className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
                <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
                {m.tasks.loadingTasks}
              </div>
            ) : null}
            {failed && !loading ? (
              <div role="alert" className="flex flex-col items-start gap-2 px-3 py-3 text-sm">
                <p className="text-muted-foreground">{m.tasks.tasksDidNotLoad}</p>
                {search?.onRetry ? (
                  <Button size="xs" variant="outline" onClick={search.onRetry}>
                    {m.common.tryAgain}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {loading || failed ? null : <CommandEmpty>{m.tasks.noTaskByTitleOrRef}</CommandEmpty>}
            {candidates.map((candidate) => {
              const problem = canLink(candidate.ref, ownRef, kind, existing);
              return (
                <CommandItem
                  key={candidate.ref}
                  value={`${candidate.ref} ${candidate.title}`}
                  disabled={problem !== null}
                  onSelect={() => {
                    onAdd(kind, candidate.ref);
                    changeOpen(false);
                  }}
                  className="items-start"
                >
                  <RefChip code={candidate.ref} className="mt-0.5" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{candidate.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{problem ?? candidate.location}</span>
                  </span>
                  <StatusBadge status={candidate.status} variant="inline" iconOnly className="mt-0.5" />
                </CommandItem>
              );
            })}
            {search?.hasMore && !loading && !failed ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">{m.tasks.moreTasks}</p>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { DependencyPicker, type DependencyPickerProps, type DependencySearch };
