import { m } from '@physalis/i18n';
import { useEffect } from 'react';

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command';
import { Popover, PopoverAnchor, PopoverContent } from '#components/popover';
import { RefChip } from '#domain/ref-chip';
import type { DocMentionCandidate } from '#lib/doc-block-editor';

export interface MentionPickerAnchor {
  x: number;
  y: number;
}

interface MentionPickerProps {
  anchor: MentionPickerAnchor | null;
  candidates: readonly DocMentionCandidate[];
  onQueryChange?: ((query: string) => void) | undefined;
  onSelect: (ref: string) => void;
  onCancel: () => void;
}

export function MentionPicker({ anchor, candidates, onQueryChange, onSelect, onCancel }: MentionPickerProps) {
  const open = anchor !== null;

  useEffect(() => {
    if (open) onQueryChange?.('');
  }, [open, onQueryChange]);

  const tasks = candidates.filter((candidate) => candidate.ref.startsWith('TASK-'));
  const docs = candidates.filter((candidate) => candidate.ref.startsWith('DOC-'));

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      {anchor ? <PopoverAnchor aria-hidden className="pointer-events-none fixed size-0" style={{ left: anchor.x, top: anchor.y }} /> : null}
      <PopoverContent
        align="start"
        className="w-80 p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
        }}
        onFocusOutside={(event) => {
          event.preventDefault();
        }}
      >
        <Command shouldFilter={false} label={m.docs.mentionTaskOrDoc}>
          <CommandInput
            placeholder={m.docs.mentionPickerSearch}
            {...(onQueryChange ? { onValueChange: onQueryChange } : {})}
          />
          <CommandList>
            <CommandEmpty className="px-2 py-6 text-center text-sm text-muted-foreground">{m.docs.mentionPickerEmpty}</CommandEmpty>
            {tasks.length > 0 ? (
              <CommandGroup heading={m.docs.tasksGroup}>
                {tasks.map((candidate) => (
                  <MentionOption key={candidate.ref} candidate={candidate} onSelect={onSelect} />
                ))}
              </CommandGroup>
            ) : null}
            {docs.length > 0 ? (
              <CommandGroup heading={m.docs.docsGroup}>
                {docs.map((candidate) => (
                  <MentionOption key={candidate.ref} candidate={candidate} onSelect={onSelect} />
                ))}
              </CommandGroup>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function MentionOption({ candidate, onSelect }: { candidate: DocMentionCandidate; onSelect: (ref: string) => void }) {
  return (
    <CommandItem
      value={candidate.ref}
      onSelect={() => {
        onSelect(candidate.ref);
      }}
    >
      <RefChip code={candidate.ref} />
      <span className="min-w-0 truncate">{candidate.title}</span>
    </CommandItem>
  );
}
