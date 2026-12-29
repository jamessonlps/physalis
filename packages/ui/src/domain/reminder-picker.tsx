import { m } from '@physalis/i18n';
import { BellPlusIcon } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';

import { Button } from '#components/button';
import { DatePicker } from '#components/date-picker';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import type { ReminderTrigger } from '#lib/domain';
import { formatDateTime } from '#lib/format';
import { combineDateTime, parseTime, reminderFireAt } from '#lib/reminder';
import { fieldFocus } from '#lib/styles';

const DAYS_BEFORE = [
  { value: '0', label: m.tasks.onDueDay },
  { value: '1', label: m.tasks.dayBefore },
  { value: '2', label: m.tasks.twoDaysBefore },
  { value: '7', label: m.tasks.weekBefore },
] as const;

type Mode = 'before-due' | 'at';

interface ReminderPickerProps {
  /** Task due date (YYYY-MM-DD); without it, the "before due date" reminder is unavailable. */
  dueDate: string | null;
  today: string;
  /** Now (ISO 8601): reminders in the past are refused. */
  now: string;
  onAdd: (trigger: ReminderTrigger) => void;
  /** Own trigger (receives asChild); without it, the "Add reminder" button. */
  children?: ReactNode;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
  /** Open on mount (for stories). */
  defaultOpen?: boolean;
}

function Form({
  dueDate,
  today,
  now,
  onCancel,
  onAdd,
}: {
  dueDate: string | null;
  today: string;
  now: string;
  onCancel: () => void;
  onAdd: (trigger: ReminderTrigger) => void;
}) {
  const [mode, setMode] = useState<Mode>(dueDate === null ? 'at' : 'before-due');
  const [daysBefore, setDaysBefore] = useState('1');
  const [date, setDate] = useState<string | null>(today);
  const [timeText, setTimeText] = useState('09:00');
  const [touched, setTouched] = useState(false);
  const timeId = useId();
  const timeHintId = useId();
  const time = parseTime(timeText);

  let trigger: ReminderTrigger | null = null;
  if (time !== null) {
    if (mode === 'before-due') trigger = { kind: 'before-due', daysBefore: Number(daysBefore), time };
    else if (date !== null) trigger = { kind: 'at', at: combineDateTime(date, time) };
  }
  const fireAt = trigger ? reminderFireAt(trigger, dueDate) : null;
  const past = fireAt !== null && fireAt <= now;
  const timeError = time === null ? m.tasks.useTimeFormat : null;
  const problem = timeError ?? (mode === 'at' && date === null ? m.tasks.chooseDate : past ? m.tasks.timeInPast : null);

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (trigger && problem === null) onAdd(trigger);
      }}
    >
      <RadioGroup
        aria-label={m.tasks.whenToRemind}
        value={mode}
        onValueChange={(next) => {
          if (next === 'before-due' || next === 'at') setMode(next);
        }}
      >
        <label className="flex cursor-pointer items-center gap-2 text-sm data-[disabled]:opacity-60" data-disabled={dueDate === null || undefined}>
          <RadioGroupItem value="before-due" disabled={dueDate === null} />
          {m.tasks.beforeDueDate}
        </label>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <RadioGroupItem value="at" />
          {m.tasks.atDateTime}
        </label>
      </RadioGroup>
      {dueDate === null ? (
        <p className="-mt-1 text-xs text-muted-foreground">{m.tasks.needsDueDate}</p>
      ) : null}

      <div className="grid grid-cols-2 gap-2">
        {mode === 'before-due' ? (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-muted-foreground">{m.tasks.howLongBefore}</span>
            <Select value={daysBefore} onValueChange={setDaysBefore}>
              <SelectTrigger aria-label={m.tasks.howLongBefore} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DAYS_BEFORE.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-muted-foreground">{m.tasks.date}</span>
            <DatePicker label={m.tasks.reminderDate} value={date} today={today} required onChange={setDate} />
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={timeId} className="text-xs font-semibold text-muted-foreground">
            {m.tasks.time}
          </label>
          <Input
            id={timeId}
            value={timeText}
            inputMode="numeric"
            placeholder="09:00"
            aria-invalid={(touched && timeError !== null) || undefined}
            aria-describedby={timeHintId}
            className={fieldFocus}
            onChange={(event) => {
              setTimeText(event.target.value);
            }}
          />
        </div>
      </div>

      <p id={timeHintId} role="status" className={problem !== null && (touched || past) ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
        {problem !== null && (touched || past)
          ? problem
          : fireAt !== null
            ? m.tasks.willNotifyOn({ dateTime: formatDateTime(fireAt) })
            : m.tasks.chooseWhen}
      </p>

      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          {m.common.cancel}
        </Button>
        <Button type="submit" size="sm" disabled={trigger === null || past}>
          {m.tasks.addReminder}
        </Button>
      </div>
    </form>
  );
}

function ReminderPicker({
  dueDate,
  today,
  now,
  onAdd,
  children,
  align = 'start',
  disabled = false,
  defaultOpen = false,
}: ReminderPickerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const trigger = children ?? (
    <Button variant="ghost" size="sm" disabled={disabled} className="text-muted-foreground">
      <BellPlusIcon />
      {m.tasks.addReminder}
    </Button>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        {trigger}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-80">
        <Form
          key={open ? 'open' : 'closed'}
          dueDate={dueDate}
          today={today}
          now={now}
          onCancel={() => {
            setOpen(false);
          }}
          onAdd={(next) => {
            onAdd(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

export { ReminderPicker, type ReminderPickerProps };
