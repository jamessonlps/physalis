import { m } from '@physalis/i18n';
import { Command as CommandPrimitive } from 'cmdk';
import { useMemo, useState } from 'react';

import { Command, CommandEmpty, CommandGroup, CommandItem, CommandList, CommandShortcut } from '#components/command';
import { Kbd } from '#components/kbd';
import { Popover, PopoverAnchor, PopoverContent } from '#components/popover';

import { DOC_BLOCK_CATALOG, groupDocBlocks, searchDocBlocks, type DocBlockEntry } from './catalog';
import type { PickerAnchor } from './block-menu-state';

interface BlockMenuProps {
  anchor: PickerAnchor | null;
  catalog?: readonly DocBlockEntry[];
  defaultQuery?: string;
  onSelect: (entry: DocBlockEntry) => void;
  onCancel: (typed: string) => void;
}

export function BlockMenu({ anchor, catalog = DOC_BLOCK_CATALOG, defaultQuery = '', onSelect, onCancel }: BlockMenuProps) {
  const open = anchor !== null;
  const [query, setQuery] = useState(defaultQuery);
  const [active, setActive] = useState('');
  const results = useMemo(() => searchDocBlocks(catalog, query), [catalog, query]);
  const grouped = query.trim() === '' ? groupDocBlocks(results) : null;
  const activeEntry = results.find((entry) => entry.id === active) ?? results[0];

  function reset() {
    setQuery(defaultQuery);
    setActive('');
  }

  function cancel(typed: string) {
    reset();
    onCancel(typed);
  }

  function pick(entry: DocBlockEntry) {
    reset();
    onSelect(entry);
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel(query);
      }}
    >
      {anchor ? <PopoverAnchor aria-hidden className="pointer-events-none fixed size-0" style={{ left: anchor.x, top: anchor.y }} /> : null}
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-80 max-w-(--radix-popover-content-available-width) p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
        onFocusOutside={(event) => {
          event.preventDefault();
        }}
      >
        <Command shouldFilter={false} label={m.docs.blockMenuLabel} value={activeEntry?.id ?? ''} onValueChange={setActive}>
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-3 text-sm">
            <span aria-hidden className="font-mono text-muted-foreground">
              /
            </span>
            <CommandPrimitive.Input
              data-slot="command-input"
              placeholder={m.docs.blockMenuSearch}
              value={query}
              onValueChange={(next) => {
                setQuery(next);
                setActive('');
              }}
              onKeyDown={(event) => {
                if (event.key === ' ' && results.length === 0) {
                  event.preventDefault();
                  cancel(`${query} `);
                }
              }}
              className="flex h-full w-full min-w-0 bg-transparent text-foreground outline-hidden placeholder:text-muted-foreground"
            />
          </div>
          <CommandList>
            <CommandEmpty>{m.docs.blockMenuEmpty}</CommandEmpty>
            {grouped
              ? grouped.map((group) => (
                  <CommandGroup key={group.id} heading={group.label}>
                    {group.entries.map((entry) => (
                      <BlockOption key={entry.id} entry={entry} onSelect={pick} />
                    ))}
                  </CommandGroup>
                ))
              : results.map((entry) => <BlockOption key={entry.id} entry={entry} onSelect={pick} />)}
          </CommandList>
          {activeEntry ? (
            <p className="min-h-9 shrink-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">{activeEntry.description}</p>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function BlockOption({ entry, onSelect }: { entry: DocBlockEntry; onSelect: (entry: DocBlockEntry) => void }) {
  const Icon = entry.icon;
  return (
    <CommandItem
      value={entry.id}
      onSelect={() => {
        onSelect(entry);
      }}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-card">
        <Icon aria-hidden />
      </span>
      <span className="min-w-0 truncate">{entry.label}</span>
      {entry.hint ? (
        <CommandShortcut>
          <Kbd>{entry.hint}</Kbd>
        </CommandShortcut>
      ) : null}
    </CommandItem>
  );
}
