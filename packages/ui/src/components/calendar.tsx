import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { addDays, formatDate, formatLongDate, formatMonthYear, parseIsoDate, toIsoDate, weekdayHeadings } from '#lib/format';
import { focusRing } from '#lib/styles';

import { Button } from './button';

const WEEKDAYS = weekdayHeadings();

function monthOf(iso: string): string {
  return `${iso.slice(0, 7)}-01`;
}

function addMonths(monthIso: string, months: number): string {
  const date = parseIsoDate(monthIso);
  return toIsoDate(new Date(date.getFullYear(), date.getMonth() + months, 1));
}

function sameDayIn(iso: string, months: number): string {
  const date = parseIsoDate(iso);
  const target = new Date(date.getFullYear(), date.getMonth() + months, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return toIsoDate(target);
}

function weeksOf(monthIso: string): string[][] {
  const first = parseIsoDate(monthIso);
  const start = addDays(monthIso, -first.getDay());
  return Array.from({ length: 6 }, (_, week) => Array.from({ length: 7 }, (_, day) => addDays(start, week * 7 + day)));
}

interface CalendarProps {
  /** Chosen day (YYYY-MM-DD) or null. */
  value: string | null;
  onSelect: (iso: string) => void;
  /** Today (YYYY-MM-DD), marked in the calendar. */
  today: string;
  /** Month shown on open; without it, the month of the value or of today. */
  defaultMonth?: string;
  /** Focuses the chosen day (or today) on mount, so keyboard navigation can follow. */
  autoFocus?: boolean;
  className?: string;
}

function Calendar({ value, onSelect, today, defaultMonth, autoFocus = false, className }: CalendarProps) {
  const [month, setMonth] = useState(() => monthOf(defaultMonth ?? value ?? today));
  const [focused, setFocused] = useState(() => value ?? today);
  const pendingFocus = useRef(autoFocus);
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focused}"]`)?.focus();
  }, [focused, month]);

  function focusDay(iso: string) {
    pendingFocus.current = true;
    setFocused(iso);
    if (monthOf(iso) !== month) setMonth(monthOf(iso));
  }

  function showMonth(delta: number) {
    setMonth(addMonths(month, delta));
    setFocused(sameDayIn(focused, delta));
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, iso: string) {
    const weekday = parseIsoDate(iso).getDay();
    const moves: Record<string, () => string> = {
      ArrowLeft: () => addDays(iso, -1),
      ArrowRight: () => addDays(iso, 1),
      ArrowUp: () => addDays(iso, -7),
      ArrowDown: () => addDays(iso, 7),
      Home: () => addDays(iso, -weekday),
      End: () => addDays(iso, 6 - weekday),
      PageUp: () => sameDayIn(iso, event.shiftKey ? -12 : -1),
      PageDown: () => sameDayIn(iso, event.shiftKey ? 12 : 1),
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      focusDay(move());
    }
  }

  const title = formatMonthYear(month);

  return (
    <div data-slot="calendar" className={cn('flex w-64 flex-col gap-2', className)}>
      <div className="flex items-center justify-between gap-2">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.format.previousMonth}
          onClick={() => {
            showMonth(-1);
          }}
        >
          <ChevronLeftIcon />
        </Button>
        <p aria-live="polite" className="text-sm font-bold text-foreground first-letter:uppercase">
          {title}
        </p>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.format.nextMonth}
          onClick={() => {
            showMonth(1);
          }}
        >
          <ChevronRightIcon />
        </Button>
      </div>

      <div ref={gridRef} role="grid" aria-label={title} className="flex flex-col gap-0.5">
        <div role="row" className="grid grid-cols-7">
          {WEEKDAYS.map((weekday) => (
            <span
              key={weekday.long}
              role="columnheader"
              aria-label={weekday.long}
              className="flex h-7 items-center justify-center text-2xs font-semibold text-muted-foreground"
            >
              {weekday.short}
            </span>
          ))}
        </div>
        {weeksOf(month).map((week) => (
          <div key={week[0]} role="row" className="grid grid-cols-7">
            {week.map((iso) => {
              const outside = monthOf(iso) !== month;
              const selected = iso === value;
              const isToday = iso === today;
              return (
                <span key={iso} role="gridcell" aria-selected={selected} className="flex justify-center">
                  <button
                    type="button"
                    data-day={iso}
                    data-outside={outside || undefined}
                    data-selected={selected || undefined}
                    data-today={isToday || undefined}
                    tabIndex={iso === focused ? 0 : -1}
                    aria-label={isToday ? m.format.dayIsToday({ date: formatLongDate(iso) }) : formatLongDate(iso)}
                    aria-current={isToday ? 'date' : undefined}
                    title={formatDate(iso)}
                    className={cn(
                      'relative flex size-8 cursor-pointer items-center justify-center rounded-md text-sm text-foreground tabular-nums',
                      'transition-colors duration-fast hover:bg-accent',
                      'data-[outside]:text-muted-foreground',
                      'data-[today]:font-bold data-[today]:text-primary',
                      'data-[today]:after:absolute data-[today]:after:bottom-1 data-[today]:after:size-1 data-[today]:after:rounded-full data-[today]:after:bg-primary',
                      'data-[selected]:bg-primary data-[selected]:font-semibold data-[selected]:text-primary-foreground data-[selected]:hover:bg-primary/90',
                      'data-[selected]:after:bg-primary-foreground',
                      focusRing,
                    )}
                    onClick={() => {
                      setFocused(iso);
                      onSelect(iso);
                    }}
                    onKeyDown={(event) => {
                      onKeyDown(event, iso);
                    }}
                  >
                    {parseIsoDate(iso).getDate()}
                  </button>
                </span>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

export { Calendar, type CalendarProps };
