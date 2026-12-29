import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { CalendarIcon, CalendarOffIcon } from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';

import { addDays, formatDate, formatLongDate, formatWeekdayAndDate, nextMonday, parseTypedDate } from '#lib/format';
import { fieldFocus, fieldInvalid, focusRing } from '#lib/styles';

import { Calendar } from './calendar';
import { Input } from './input';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

interface DatePickerProps extends Omit<ComponentProps<'button'>, 'value' | 'onChange' | 'children'> {
  /** Chosen date (YYYY-MM-DD) or null. */
  value: string | null;
  onChange: (value: string | null) => void;
  /** Today (YYYY-MM-DD): shortcuts and the mark in the calendar. */
  today: string;
  /** Field name, such as "Due date": the box title and the name for screen readers. */
  label: string;
  /** Default trigger text when there is no date. */
  placeholder?: string;
  /** Own trigger (receives asChild), such as a table row cell; without it, a field with the date. */
  children?: ReactNode;
  align?: 'start' | 'center' | 'end';
  /** Without the "No date" shortcut, for required dates. */
  required?: boolean;
  /** Opened on mount (for stories). */
  defaultOpen?: boolean;
}

function DatePicker({
  value,
  onChange,
  today,
  label,
  placeholder = m.format.noDate,
  children,
  align = 'start',
  required = false,
  defaultOpen = false,
  disabled,
  className,
  ...triggerProps
}: DatePickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [draft, setDraft] = useState(value ? formatDate(value) : '');
  const [invalid, setInvalid] = useState(false);
  const inputId = useId();
  const hintId = useId();

  const shortcuts = [
    { label: m.format.today, value: today },
    { label: m.format.tomorrow, value: addDays(today, 1) },
    { label: m.format.nextWeek, value: nextMonday(today) },
  ];

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setDraft(value ? formatDate(value) : '');
      setInvalid(false);
    }
  }

  function choose(next: string | null) {
    onChange(next);
    setOpen(false);
  }

  function readDraft(): string | null | undefined {
    if (draft.trim() === '') return required ? undefined : null;
    return parseTypedDate(draft, today) ?? undefined;
  }

  const preview = readDraft();

  const trigger = children ?? (
    <button
      type="button"
      data-slot="date-picker-trigger"
      disabled={disabled}
      aria-label={value ? `${label}: ${formatDate(value)}` : `${label}: ${placeholder}`}
      className={cn(
        'flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-2.5 text-left text-sm shadow-xs',
        'transition duration-fast ease-standard hover:bg-accent/50 disabled:cursor-not-allowed disabled:opacity-50',
        fieldFocus,
        fieldInvalid,
        className,
      )}
      {...triggerProps}
    >
      <CalendarIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      {value ? (
        <span className="truncate text-foreground tabular-nums">{formatDate(value)}</span>
      ) : (
        <span className="truncate text-muted-foreground">{placeholder}</span>
      )}
    </button>
  );

  const shortcutButton = cn(
    'flex h-8 w-full cursor-pointer items-center justify-between gap-3 rounded-md px-2 text-left text-sm whitespace-nowrap text-foreground',
    'transition-colors duration-fast hover:bg-accent data-[current]:bg-primary/8 data-[current]:font-semibold data-[current]:text-primary',
    focusRing,
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-auto max-w-(--radix-popover-content-available-width) p-0" aria-label={label}>
        <form
          className="flex flex-col gap-1 border-b border-border p-3"
          onSubmit={(event) => {
            event.preventDefault();
            const next = readDraft();
            if (next === undefined) {
              setInvalid(true);
              return;
            }
            choose(next);
          }}
        >
          <label htmlFor={inputId} className="text-xs font-semibold text-muted-foreground">
            {label}
          </label>
          <Input
            id={inputId}
            autoComplete="off"
            placeholder={m.format.datePlaceholder}
            value={draft}
            aria-invalid={invalid || undefined}
            aria-describedby={hintId}
            className="tabular-nums"
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
          />
          <p id={hintId} className={cn('text-xs', invalid ? 'text-destructive' : 'text-muted-foreground')}>
            {invalid
              ? m.format.dateNotUnderstood
              : preview
                ? <span className="first-letter:uppercase">{formatLongDate(preview)}</span>
                : m.format.dateHint}
          </p>
        </form>
        <div className="flex flex-col gap-3 p-3 sm:flex-row">
          <ul aria-label={m.format.dateShortcuts} className="flex flex-col gap-0.5 sm:w-56 sm:border-r sm:border-border sm:pr-3">
            {shortcuts.map((shortcut) => (
              <li key={shortcut.label}>
                <button
                  type="button"
                  data-current={shortcut.value === value || undefined}
                  className={shortcutButton}
                  onClick={() => {
                    choose(shortcut.value);
                  }}
                >
                  <span>{shortcut.label}</span>
                  <span className="text-xs font-normal text-muted-foreground tabular-nums">
                    {formatWeekdayAndDate(shortcut.value)}
                  </span>
                </button>
              </li>
            ))}
            {required ? null : (
              <li>
                <button
                  type="button"
                  data-current={value === null || undefined}
                  className={shortcutButton}
                  onClick={() => {
                    choose(null);
                  }}
                >
                  <span>{m.format.noDate}</span>
                  <CalendarOffIcon aria-hidden className="size-3.5 text-muted-foreground" />
                </button>
              </li>
            )}
          </ul>
          <Calendar
            value={value}
            today={today}
            onSelect={(iso) => {
              choose(iso);
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

export { DatePicker, type DatePickerProps };
