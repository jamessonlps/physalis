import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { fieldFocus, fieldInvalid } from '#lib/styles';

import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from './command';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface ComboboxOption {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  keywords?: string[];
}

interface ComboboxBaseProps {
  options: ComboboxOption[];
  label: string;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  onCreate?: (text: string) => void;
  createLabel?: string;
  children?: ReactNode;
  size?: 'sm' | 'default';
  disabled?: boolean;
  align?: 'start' | 'center' | 'end';
  defaultOpen?: boolean;
  className?: string;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
}

interface SingleProps extends ComboboxBaseProps {
  multiple?: false;
  value: string | null;
  onChange: (value: string | null) => void;
}

interface MultipleProps extends ComboboxBaseProps {
  multiple: true;
  value: string[];
  onChange: (value: string[]) => void;
}

type ComboboxProps = SingleProps | MultipleProps;

function summary(options: ComboboxOption[], selected: string[]): string | null {
  const labels = selected.flatMap((value) => options.find((option) => option.value === value)?.label ?? []);
  if (labels.length === 0) return null;
  if (labels.length <= 2) return labels.join(', ');
  return m.common.andMore({ first: labels[0] ?? '', count: labels.length - 1 });
}

function Combobox(props: ComboboxProps) {
  const {
    options,
    label,
    placeholder = m.common.choose,
    searchPlaceholder = m.common.search,
    emptyText = m.common.nothingFound,
    onCreate,
    createLabel = m.common.create,
    children,
    size = 'default',
    disabled = false,
    align = 'start',
    defaultOpen = false,
    className,
    ...fieldProps
  } = props;
  const [open, setOpen] = useState(defaultOpen);
  const [query, setQuery] = useState('');
  const selected = props.multiple ? props.value : props.value === null ? [] : [props.value];
  const selectedOption = props.multiple ? undefined : options.find((option) => option.value === props.value);
  const text = summary(options, selected);
  const trimmed = query.trim();
  const exists = options.some((option) => option.label.toLowerCase() === trimmed.toLowerCase());

  function toggle(value: string) {
    if (props.multiple) {
      props.onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
      return;
    }
    props.onChange(props.value === value ? null : value);
    setOpen(false);
  }

  const trigger = children ?? (
    <button
      type="button"
      role="combobox"
      aria-expanded={open}
      aria-label={text ? `${label}: ${text}` : label}
      disabled={disabled}
      data-size={size}
      data-placeholder={text === null || undefined}
      id={fieldProps.id}
      aria-describedby={fieldProps['aria-describedby']}
      aria-invalid={fieldProps['aria-invalid']}
      className={cn(
        'flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-2.5 text-left text-sm text-foreground shadow-xs',
        'transition duration-fast ease-standard hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50',
        'data-[size=default]:h-8 data-[size=sm]:h-7 data-[placeholder]:text-muted-foreground',
        fieldFocus,
        fieldInvalid,
        className,
      )}
    >
      {selectedOption?.icon ? <span className="flex shrink-0">{selectedOption.icon}</span> : null}
      <span className="min-w-0 flex-1 truncate">{text ?? placeholder}</span>
      <ChevronsUpDownIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </button>
  );

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setQuery('');
      }}
    >
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-(--radix-popover-trigger-width) min-w-64 p-0">
        <Command label={label}>
          <CommandInput placeholder={searchPlaceholder} value={query} onValueChange={setQuery} />
          <CommandList>
            {onCreate ? null : <CommandEmpty>{emptyText}</CommandEmpty>}
            <CommandGroup>
              {options.map((option) => {
                const checked = selected.includes(option.value);
                return (
                  <CommandItem
                    key={option.value}
                    value={`${option.label} ${option.value}`}
                    keywords={[...(option.keywords ?? []), ...(option.description ? [option.description] : [])]}
                    onSelect={() => {
                      toggle(option.value);
                    }}
                  >
                    {option.icon ? <span className="flex shrink-0">{option.icon}</span> : null}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{option.label}</span>
                      {option.description ? (
                        <span className="truncate text-xs text-muted-foreground">{option.description}</span>
                      ) : null}
                    </span>
                    <CheckIcon aria-hidden className={cn('text-primary', checked ? 'opacity-100' : 'opacity-0')} />
                  </CommandItem>
                );
              })}
            </CommandGroup>
            {onCreate && trimmed !== '' && !exists ? (
              <>
                <CommandSeparator alwaysRender />
                <CommandGroup forceMount>
                  <CommandItem
                    forceMount
                    value={`__create__ ${trimmed}`}
                    onSelect={() => {
                      onCreate(trimmed);
                      setQuery('');
                      if (!props.multiple) setOpen(false);
                    }}
                  >
                    <PlusIcon className="text-primary" />
                    <span className="truncate">
                      {createLabel} <span className="font-semibold">“{trimmed}”</span>
                    </span>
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

export { Combobox, type ComboboxProps };
