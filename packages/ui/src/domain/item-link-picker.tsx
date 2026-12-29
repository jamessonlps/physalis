import { m } from '@physalis/i18n';
import { LinkIcon, LoaderCircleIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import type { ItemLinkTarget } from '#lib/domain';
import { ALREADY_LINKED_LABEL, isAlreadyLinked, LINK_DOC_LABEL, LINK_TASK_LABEL, RETRY_LABEL } from '#lib/references';

import type { DependencySearch } from './dependency-picker';
import { RefChip } from './ref-chip';
import { StatusBadge } from './status-badge';

interface ItemLinkPickerProps {
  /** What the picker links: a doc to a task ("Link doc") or a task to a doc ("Link task"). */
  kind: 'doc' | 'task';
  /** The items to offer, with the place where they are; the search is by title or ref. */
  candidates: ItemLinkTarget[];
  /** Server search (see `DependencySearch`); without it, the picker filters `candidates` on the client. */
  search?: DependencySearch;
  /** Refs already linked: they appear disabled, with "Already linked". */
  existing?: readonly string[];
  onAdd: (ref: string) => void;
  /** Own trigger (receives asChild); without it, the "Link doc" or "Link task" button. */
  children?: ReactNode;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  /** Term typed on mount (for stories). */
  defaultQuery?: string;
}

const TEXTS = {
  doc: { trigger: LINK_DOC_LABEL, label: m.docs.pickerDocLabel, empty: m.docs.pickerDocEmpty },
  task: { trigger: LINK_TASK_LABEL, label: m.docs.pickerTaskLabel, empty: m.docs.pickerTaskEmpty },
} as const;

const TASK_START_HINT = m.docs.pickerTaskStart;

function ItemLinkPicker({ kind, candidates, search, existing = [], onAdd, children, defaultOpen = false, defaultQuery = '' }: ItemLinkPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState(defaultQuery);
  const loading = search?.loading ?? false;
  const failed = search?.error ?? false;
  const texts = TEXTS[kind];
  const asksForTerm = kind === 'task' && search !== undefined && query.trim() === '' && candidates.length === 0;

  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery('');
      search?.onQueryChange('');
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
            {texts.trigger}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <Command label={texts.label} shouldFilter={search === undefined}>
          <CommandInput placeholder={m.docs.pickerSearch} value={query} onValueChange={changeQuery} />
          <CommandList aria-busy={loading}>
            {loading ? (
              <div role="status" className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground">
                <LoaderCircleIcon aria-hidden className="size-4 animate-spin" />
                {m.docs.searching}
              </div>
            ) : null}
            {failed && !loading ? (
              <div role="alert" className="flex flex-col items-start gap-2 px-3 py-3 text-sm">
                <p className="text-muted-foreground">{m.docs.searchError}</p>
                {search?.onRetry ? (
                  <Button size="xs" variant="outline" onClick={search.onRetry}>
                    {RETRY_LABEL}
                  </Button>
                ) : null}
              </div>
            ) : null}
            {loading || failed ? null : asksForTerm ? (
              <p className="px-3 py-6 text-center text-sm text-muted-foreground">{TASK_START_HINT}</p>
            ) : (
              <CommandEmpty>{texts.empty}</CommandEmpty>
            )}
            {candidates.map((candidate) => {
              const linked = isAlreadyLinked(candidate.ref, existing);
              return (
                <CommandItem
                  key={candidate.ref}
                  value={`${candidate.ref} ${candidate.title}`}
                  disabled={linked}
                  onSelect={() => {
                    onAdd(candidate.ref);
                    changeOpen(false);
                  }}
                  className="items-start"
                >
                  <RefChip code={candidate.ref} className="mt-0.5" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{candidate.title}</span>
                    <span className="truncate text-xs text-muted-foreground">{linked ? ALREADY_LINKED_LABEL : candidate.location}</span>
                  </span>
                  {candidate.status ? <StatusBadge status={candidate.status} variant="inline" iconOnly className="mt-0.5" /> : null}
                </CommandItem>
              );
            })}
            {search?.hasMore && !loading && !failed ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">{m.docs.pickerMore}</p>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { ItemLinkPicker, type ItemLinkPickerProps };
