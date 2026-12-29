import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { useId, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { NumberInput } from '#components/number-input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { WEEKDAY_LABEL, WEEKDAY_SHORT, WEEKDAYS, type Recurrence, type RecurrenceRule, type Weekday } from '#lib/domain';
import { formatDate, formatWeekdayAndDate } from '#lib/format';
import { describeRecurrence, nextDueDate, nextOccurrences } from '#lib/recurrence';
import { fieldFocus, focusRing } from '#lib/styles';

type RuleKind = RecurrenceRule['kind'] | 'none';

const KIND_LABEL: Record<RuleKind, string> = {
  none: m.tasks.doesNotRepeat,
  daily: m.tasks.everyDay,
  weekly: m.tasks.everyWeekChosenDays,
  monthly: m.tasks.everyMonth,
  'every-n-days': m.tasks.everyNDays,
};

const KINDS: readonly RuleKind[] = ['none', 'daily', 'weekly', 'monthly', 'every-n-days'];

function isRuleKind(value: string): value is RuleKind {
  return KINDS.some((kind) => kind === value);
}

function ruleOf(kind: RuleKind, weekdays: Weekday[], interval: number): RecurrenceRule | null {
  switch (kind) {
    case 'none':
      return null;
    case 'daily':
      return { kind: 'daily' };
    case 'monthly':
      return { kind: 'monthly' };
    case 'weekly':
      return { kind: 'weekly', weekdays };
    case 'every-n-days':
      return { kind: 'every-n-days', interval };
  }
}

interface RecurrencePickerProps {
  value: Recurrence | null;
  /** New rule; null leaves the task not repeating. */
  onChange: (recurrence: Recurrence | null) => void;
  /** Task due date (YYYY-MM-DD): where the preview counts from when the rule starts from the due date. */
  dueDate: string | null;
  today: string;
  /** Own trigger (receives asChild); without it, a button with the current rule. */
  children?: ReactNode;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
}

function Form({
  value,
  dueDate,
  today,
  onCancel,
  onSave,
}: {
  value: Recurrence | null;
  dueDate: string | null;
  today: string;
  onCancel: () => void;
  onSave: (recurrence: Recurrence | null) => void;
}) {
  const [kind, setKind] = useState<RuleKind>(value?.rule.kind ?? 'none');
  const [weekdays, setWeekdays] = useState<Weekday[]>(value?.rule.kind === 'weekly' ? value.rule.weekdays : []);
  const [interval, setInterval] = useState<number>(value?.rule.kind === 'every-n-days' ? value.rule.interval : 3);
  const [from, setFrom] = useState<Recurrence['from']>(value?.from ?? 'due');
  const labelId = useId();

  const rule = ruleOf(kind, weekdays, interval);
  const invalid = kind === 'weekly' && weekdays.length === 0;
  const base = from === 'due' && dueDate !== null ? dueDate : today;
  const preview = rule ? nextOccurrences(rule, base, 4) : [];
  const following = rule ? nextDueDate({ rule, from }, dueDate, today) : null;

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (invalid) return;
        onSave(rule ? { rule, from } : null);
      }}
    >
      <div className="flex flex-col gap-1">
        <label id={labelId} className="text-xs font-semibold text-muted-foreground">
          {m.tasks.repeat}
        </label>
        <Select
          value={kind}
          onValueChange={(next) => {
            if (isRuleKind(next)) setKind(next);
          }}
        >
          <SelectTrigger aria-labelledby={labelId} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {KINDS.map((item) => (
              <SelectItem key={item} value={item}>
                {KIND_LABEL[item]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {kind === 'weekly' ? (
        <fieldset className="flex flex-col gap-1.5">
          <legend className="pb-1 text-xs font-semibold text-muted-foreground">{m.tasks.onDays}</legend>
          <div className="flex gap-1">
            {WEEKDAYS.map((day) => {
              const on = weekdays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  aria-label={WEEKDAY_LABEL[day]}
                  title={WEEKDAY_LABEL[day]}
                  onClick={() => {
                    setWeekdays(on ? weekdays.filter((item) => item !== day) : [...weekdays, day]);
                  }}
                  className={cn(
                    'h-8 flex-1 cursor-pointer rounded-md border text-xs font-semibold transition-colors duration-fast',
                    on ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-card text-foreground hover:bg-accent',
                    fieldFocus,
                  )}
                >
                  {WEEKDAY_SHORT[day]}
                </button>
              );
            })}
          </div>
          {invalid ? <p className="text-xs text-destructive">{m.tasks.pickOneDay}</p> : null}
        </fieldset>
      ) : null}

      {kind === 'every-n-days' ? (
        <div className="flex items-center gap-2">
          <span className="text-sm text-foreground">{m.tasks.every}</span>
          <NumberInput
            aria-label={m.tasks.intervalInDays}
            value={interval}
            min={1}
            max={365}
            suffix={m.tasks.daysSuffix({ count: interval })}
            onChange={(next) => {
              setInterval(next ?? 1);
            }}
          />
        </div>
      ) : null}

      {rule ? (
        <>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="pb-1 text-xs font-semibold text-muted-foreground">{m.tasks.countFrom}</legend>
            <RadioGroup
              value={from}
              onValueChange={(next) => {
                if (next === 'due' || next === 'closed') setFrom(next);
              }}
            >
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <RadioGroupItem value="due" />
                {m.tasks.fromDueDate}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <RadioGroupItem value="closed" />
                {m.tasks.fromClosing}
              </label>
            </RadioGroup>
          </fieldset>

          <div className="flex flex-col gap-1.5 rounded-md bg-secondary px-2.5 py-2">
            <p className="text-xs font-semibold text-secondary-foreground">{m.tasks.nextOccurrences}</p>
            {invalid ? (
              <p className="text-xs text-muted-foreground">{m.tasks.chooseDays}</p>
            ) : (
              <ol className="flex flex-col gap-0.5 text-sm tabular-nums text-foreground">
                {preview.map((date) => (
                  <li key={date}>{formatWeekdayAndDate(date)}</li>
                ))}
              </ol>
            )}
            {from === 'due' && dueDate === null ? (
              <p className="text-xs text-muted-foreground">{m.tasks.previewFromToday}</p>
            ) : null}
          </div>

          <p className="text-xs text-pretty text-muted-foreground">
            {following
              ? m.tasks.nextBornWithDue({ date: formatDate(following) })
              : m.tasks.nextBornByRule}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted-foreground">{m.tasks.noRecurrenceNote}</p>
      )}

      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={invalid}>
          {m.common.save}
        </Button>
      </div>
    </form>
  );
}

function RecurrencePicker({
  value,
  onChange,
  dueDate,
  today,
  children,
  align = 'start',
  disabled = false,
  defaultOpen = false,
}: RecurrencePickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const trigger = children ?? (
    <button
      type="button"
      disabled={disabled}
      className={cn(
        'flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-sm transition-colors duration-fast hover:bg-accent disabled:cursor-default disabled:hover:bg-transparent',
        focusRing,
      )}
    >
      {value ? <span className="truncate">{describeRecurrence(value)}</span> : <span className="text-muted-foreground">{m.tasks.doesNotRepeat}</span>}
    </button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80">
        <Form
          key={open ? 'open' : 'closed'}
          value={value}
          dueDate={dueDate}
          today={today}
          onCancel={() => {
            setOpen(false);
          }}
          onSave={(next) => {
            onChange(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export { RecurrencePicker, type RecurrencePickerProps };
