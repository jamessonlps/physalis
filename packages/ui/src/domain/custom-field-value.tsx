import { cn } from 'cn';
import { CheckIcon, XIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { Command, CommandGroup, CommandItem, CommandList, CommandSeparator } from '#components/command';
import { DatePicker } from '#components/date-picker';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import type { CustomFieldData as FieldValue, CustomFieldDef } from '#lib/domain';
import { formatDate, formatNumber, formatShortDate, parseNumber } from '#lib/format';
import { focusRing } from '#lib/styles';

import { CategoryBadge } from './category-badge';

type CustomFieldVariant = 'panel' | 'cell' | 'card';

function fieldValueText(field: CustomFieldDef, value: FieldValue): string | null {
  if (value === null) return null;
  switch (field.type) {
    case 'text':
      return typeof value === 'string' && value !== '' ? value : null;
    case 'number':
      return typeof value === 'number' ? formatNumber(value) : null;
    case 'date':
      return typeof value === 'string' ? formatDate(value) : null;
    case 'dropdown':
      return field.options.find((option) => option.id === value)?.label ?? null;
  }
}

interface FieldDisplayProps {
  field: CustomFieldDef;
  value: FieldValue;
  today: string;
  variant?: CustomFieldVariant;
}

function CustomFieldDisplay({ field, value, today, variant = 'panel' }: FieldDisplayProps) {
  const empty = variant === 'panel' ? <span className="text-muted-foreground">{m.organize.emptyValue}</span> : <span className="text-priority-none">–</span>;
  if (value === null || value === '') return empty;
  switch (field.type) {
    case 'dropdown': {
      const option = field.options.find((item) => item.id === value);
      return option ? <CategoryBadge color={option.color}>{option.label}</CategoryBadge> : <span className="text-muted-foreground">{m.organize.removedOption}</span>;
    }
    case 'date':
      return typeof value === 'string' ? (
        <span className="truncate tabular-nums">{variant === 'panel' ? formatDate(value) : formatShortDate(value, today)}</span>
      ) : (
        empty
      );
    case 'number':
      return typeof value === 'number' ? <span className="truncate tabular-nums">{formatNumber(value)}</span> : empty;
    case 'text':
      return typeof value === 'string' ? <span className="truncate">{value}</span> : empty;
  }
}

const TRIGGER: Record<CustomFieldVariant, string> = {
  panel: 'flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm',
  cell: 'flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-left text-sm',
  card: 'flex min-w-0 items-center gap-1.5 text-left text-xs',
};

function TextEditor({
  field,
  value,
  onSave,
  onCancel,
}: {
  field: CustomFieldDef;
  value: FieldValue;
  onSave: (value: FieldValue) => void;
  onCancel: () => void;
}) {
  const isNumber = field.type === 'number';
  const [draft, setDraft] = useState(value === null ? '' : isNumber && typeof value === 'number' ? formatNumber(value) : String(value));
  const [invalid, setInvalid] = useState(false);
  const inputId = useId();
  const hintId = useId();

  function commit() {
    if (draft.trim() === '') {
      onSave(null);
      return;
    }
    if (!isNumber) {
      onSave(draft.trim());
      return;
    }
    const number = parseNumber(draft);
    if (number === null) {
      setInvalid(true);
      return;
    }
    onSave(number);
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <label htmlFor={inputId} className="text-xs font-semibold text-muted-foreground">
        {field.name}
      </label>
      <Input
        id={inputId}
        autoFocus
        className="mt-1"
        inputMode={isNumber ? 'decimal' : 'text'}
        placeholder={isNumber ? m.organize.numberExample : m.organize.writeValue}
        value={draft}
        aria-invalid={invalid || undefined}
        aria-describedby={hintId}
        onChange={(event) => {
          setDraft(event.target.value);
          setInvalid(false);
        }}
      />
      <p id={hintId} className={cn('mt-1.5 text-xs', invalid ? 'text-destructive' : 'text-muted-foreground')}>
        {invalid ? m.organize.invalidNumber({ text: draft }) : m.organize.leaveEmpty}
      </p>
      <div className="mt-3 flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" size="sm">
          {m.common.save}
        </Button>
      </div>
    </form>
  );
}

function DropdownEditor({
  field,
  value,
  onSave,
}: {
  field: CustomFieldDef;
  value: FieldValue;
  onSave: (value: FieldValue) => void;
}) {
  return (
    <Command label={field.name}>
      <CommandList>
        <CommandGroup heading={field.name}>
          {field.options.map((option) => (
            <CommandItem
              key={option.id}
              value={`${option.label} ${option.id}`}
              onSelect={() => {
                onSave(option.id);
              }}
            >
              <span className="flex min-w-0 flex-1">
                <CategoryBadge color={option.color}>{option.label}</CategoryBadge>
              </span>
              <CheckIcon aria-hidden className={cn('text-primary', value === option.id ? 'opacity-100' : 'opacity-0')} />
            </CommandItem>
          ))}
        </CommandGroup>
        {value !== null ? (
          <>
            <CommandSeparator />
            <CommandGroup>
              <CommandItem
                value={m.organize.clearFieldValueKeywords}
                onSelect={() => {
                  onSave(null);
                }}
              >
                <XIcon />
                {m.organize.clearFieldValue}
              </CommandItem>
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
    </Command>
  );
}

interface CustomFieldValueProps {
  field: CustomFieldDef;
  value: FieldValue;
  /** Today (YYYY-MM-DD), for relative dates and the calendar. */
  today: string;
  /** With this function, the value is editable in place; without it, read-only. */
  onChange?: (value: FieldValue) => void;
  variant?: CustomFieldVariant;
  align?: 'start' | 'center' | 'end';
  /** Editor open on mount (for stories). */
  defaultOpen?: boolean;
}

function CustomFieldValue({ field, value, today, onChange, variant = 'panel', align = 'start', defaultOpen = false }: CustomFieldValueProps) {
  const [open, setOpen] = useState(defaultOpen);
  const display = <CustomFieldDisplay field={field} value={value} today={today} variant={variant} />;

  if (!onChange) return <span className={cn(TRIGGER[variant], 'cursor-default')}>{display}</span>;

  function save(next: FieldValue) {
    onChange?.(next);
    setOpen(false);
  }

  const trigger: ReactNode = (
    <button
      type="button"
      aria-label={m.organize.fieldValueAria({ name: field.name, value: fieldValueText(field, value) ?? m.organize.emptyValueSpoken })}
      className={cn(TRIGGER[variant], 'transition-colors duration-fast hover:bg-accent', focusRing)}
    >
      {display}
    </button>
  );

  if (field.type === 'date') {
    return (
      <DatePicker
        label={field.name}
        value={typeof value === 'string' ? value : null}
        today={today}
        align={align}
        defaultOpen={defaultOpen}
        onChange={(next) => {
          onChange(next);
        }}
      >
        {trigger}
      </DatePicker>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align={align} className={field.type === 'dropdown' ? 'w-64 p-0' : 'w-64'}>
        {field.type === 'dropdown' ? (
          <DropdownEditor field={field} value={value} onSave={save} />
        ) : (
          <TextEditor
            field={field}
            value={value}
            onSave={save}
            onCancel={() => {
              setOpen(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}

export {
  CustomFieldDisplay,
  CustomFieldValue,
  fieldValueText,
  type CustomFieldValueProps,
  type CustomFieldVariant,
};
