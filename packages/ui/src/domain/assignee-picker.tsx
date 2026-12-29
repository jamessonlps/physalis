import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, UserRoundIcon, UserRoundXIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import type { Actor } from '#lib/domain';
import { fieldFocus } from '#lib/styles';

import { ActorAvatar, actorLabel } from './actor-avatar';

interface AssigneePickerProps {
  /** Current assignee, or null. */
  value: Actor | null;
  /** Who can answer for the task: you and the workspace agents. */
  people: Actor[];
  /** Id of the new assignee; null removes the assignee. */
  onChange: (actorId: string | null) => void;
  /** Own trigger (receives asChild), like a row cell; without it, a field with the avatar and the name. */
  children?: ReactNode;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
}

function AssigneeLabel({ actor, compact = false }: { actor: Actor | null; compact?: boolean }) {
  if (!actor) {
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <UserRoundIcon aria-hidden className="size-4 shrink-0 text-priority-none" />
        {compact ? <span className="sr-only">{m.tasks.noAssignee}</span> : <span className="truncate">{m.tasks.noAssignee}</span>}
      </span>
    );
  }
  if (compact) return <ActorAvatar actor={actor} size="xs" />;
  return <ActorAvatar actor={actor} size="xs" showName />;
}

function AssigneePicker({
  value,
  people,
  onChange,
  children,
  align = 'start',
  disabled = false,
  defaultOpen = false,
}: AssigneePickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const humans = people
    .filter((actor) => actor.kind === 'human')
    .sort((a, b) => Number(b.isCurrentUser === true) - Number(a.isCurrentUser === true));
  const agents = people.filter((actor) => actor.kind === 'agent');

  function choose(actorId: string | null) {
    onChange(actorId);
    setOpen(false);
  }

  function option(actor: Actor) {
    return (
      <CommandItem
        key={actor.id}
        value={`${actor.name} ${actorLabel(actor)} ${actor.id}`}
        onSelect={() => {
          choose(actor.id);
        }}
      >
        <ActorAvatar actor={actor} size="xs" withTooltip={false} />
        <span className="min-w-0 flex-1 truncate">
          {actorLabel(actor)}
          {actor.isCurrentUser === true ? <span className="text-muted-foreground"> ({actor.name})</span> : null}
        </span>
        {actor.kind === 'agent' ? <span className="text-xs font-semibold text-actor-agent">{m.tasks.agent}</span> : null}
        <CheckIcon aria-hidden className={cn('text-primary', value?.id === actor.id ? 'opacity-100' : 'opacity-0')} />
      </CommandItem>
    );
  }

  const trigger = children ?? (
    <button
      type="button"
      disabled={disabled}
      aria-label={value ? m.tasks.assigneeLabel({ name: actorLabel(value) }) : m.tasks.assigneeNone}
      className={cn(
        'flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm transition-colors duration-fast hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent',
        fieldFocus,
      )}
    >
      <AssigneeLabel actor={value} />
    </button>
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-64 p-0">
        <Command label={m.tasks.assignee}>
          <CommandInput placeholder={m.tasks.searchAssignee} />
          <CommandList>
            <CommandEmpty>{m.tasks.noOneByName}</CommandEmpty>
            {humans.length > 0 ? <CommandGroup heading={m.tasks.people}>{humans.map(option)}</CommandGroup> : null}
            {agents.length > 0 ? <CommandGroup heading={m.tasks.agents}>{agents.map(option)}</CommandGroup> : null}
            {value ? (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem
                    value={m.tasks.removeAssigneeKeywords}
                    onSelect={() => {
                      choose(null);
                    }}
                  >
                    <UserRoundXIcon />
                    {m.tasks.removeAssignee}
                  </CommandItem>
                </CommandGroup>
              </>
            ) : null}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

export { AssigneeLabel, AssigneePicker, type AssigneePickerProps };
