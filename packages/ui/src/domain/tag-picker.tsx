import { cn } from 'cn';
import { CheckIcon, PlusIcon, TagIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '#components/command';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RichMessage } from '#components/rich-message';
import type { CategoryColor, NewTagInput, Tag } from '#lib/domain';
import { fieldFocus } from '#lib/styles';

import { CategoryColorPicker } from './category-color-picker';
import { TagChip, TagChips } from './tag-chip';

interface TagPickerProps {
  /** The workspace's tags. */
  tags: Tag[];
  /** Ids of the chosen tags. */
  value: string[];
  onChange: (tagIds: string[]) => void;
  /**
   * With this function, a typed text that does not exist becomes "Create tag" with the color choice. The parent
   * creates the tag and, if it makes sense, applies it right away.
   */
  onCreate?: (input: NewTagInput) => void;
  /** Own trigger (receives asChild); without it, a field with the chosen tags. */
  children?: ReactNode;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
  /** Already on the create step, with this name (for stories). */
  defaultCreating?: string;
}

function CreateStep({
  name,
  onBack,
  onCreate,
}: {
  name: string;
  onBack: () => void;
  onCreate: (input: NewTagInput) => void;
}) {
  const [color, setColor] = useState<CategoryColor>('blue');
  return (
    <form
      className="flex flex-col gap-3 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({ name, color });
      }}
    >
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-semibold text-muted-foreground">{m.organize.newTag}</p>
        <div>
          <TagChip tag={{ id: 'preview', name, color }} />
        </div>
      </div>
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-semibold text-muted-foreground">{m.organize.color}</p>
        <CategoryColorPicker value={color} onChange={setColor} />
      </div>
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onBack}>
          {m.organize.back}
        </Button>
        <Button type="submit" size="sm">
          {m.organize.createTag}
        </Button>
      </div>
    </form>
  );
}

function TagPicker({
  tags,
  value,
  onChange,
  onCreate,
  children,
  align = 'start',
  disabled = false,
  defaultOpen = false,
  defaultCreating,
}: TagPickerProps) {
  const [open, setOpen] = useState(defaultOpen || defaultCreating !== undefined);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState<string | null>(defaultCreating ?? null);
  const trimmed = query.trim();
  const exists = tags.some((tag) => tag.name.toLowerCase() === trimmed.toLowerCase());
  const selected = tags.filter((tag) => value.includes(tag.id));

  function toggle(tagId: string) {
    onChange(value.includes(tagId) ? value.filter((id) => id !== tagId) : [...value, tagId]);
  }

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery('');
      setCreating(null);
    }
  }

  const trigger = children ?? (
    <button
      type="button"
      disabled={disabled}
      aria-label={selected.length > 0 ? m.organize.tagsSelected({ names: selected.map((tag) => tag.name).join(', ') }) : m.organize.addTag}
      className={cn(
        'flex min-h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm transition-colors duration-fast hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent',
        fieldFocus,
      )}
    >
      {selected.length > 0 ? (
        <TagChips tags={selected} max={3} />
      ) : (
        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
          <TagIcon aria-hidden className="size-4" />
          {m.organize.addTag}
        </span>
      )}
    </button>
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80 p-0">
        {creating !== null && onCreate ? (
          <CreateStep
            name={creating}
            onBack={() => {
              setCreating(null);
            }}
            onCreate={(input) => {
              onCreate(input);
              handleOpenChange(false);
            }}
          />
        ) : (
          <Command label={m.organize.tags}>
            <CommandInput placeholder={m.organize.searchOrCreateTag} value={query} onValueChange={setQuery} />
            <CommandList>
              {onCreate ? null : <CommandEmpty>{m.organize.noTagFound}</CommandEmpty>}
              <CommandGroup>
                {tags.map((tag) => (
                  <CommandItem
                    key={tag.id}
                    value={`${tag.name} ${tag.id}`}
                    onSelect={() => {
                      toggle(tag.id);
                    }}
                  >
                    <span className="flex min-w-0 flex-1">
                      <TagChip tag={tag} />
                    </span>
                    <CheckIcon aria-hidden className={cn('text-primary', value.includes(tag.id) ? 'opacity-100' : 'opacity-0')} />
                  </CommandItem>
                ))}
              </CommandGroup>
              {onCreate && trimmed !== '' && !exists ? (
                <>
                  <CommandSeparator alwaysRender />
                  <CommandGroup forceMount>
                    <CommandItem
                      forceMount
                      value={`__create__ ${trimmed}`}
                      onSelect={() => {
                        setCreating(trimmed);
                      }}
                    >
                      <PlusIcon className="text-primary" />
                      <span className="truncate">
                        <RichMessage text={m.organize.createNamedTag} marks={{ name: () => <span className="font-semibold">“{trimmed}”</span> }} />
                      </span>
                    </CommandItem>
                  </CommandGroup>
                </>
              ) : null}
            </CommandList>
          </Command>
        )}
      </PopoverContent>
    </Popover>
  );
}

export { TagPicker, type TagPickerProps };
