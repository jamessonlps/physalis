import { m } from '@physalis/i18n';
import { cn } from 'cn';
import {
  BugIcon,
  CheckIcon,
  FlagTriangleRightIcon,
  FlaskConicalIcon,
  SquareCheckBigIcon,
  WandSparklesIcon,
  type LucideIcon,
} from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { DatePicker } from '#components/date-picker';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import {
  PRIORITIES,
  PRIORITY_LABEL,
  STATUS_GROUP_LABEL,
  STATUS_GROUPS,
  TASK_TYPE_LABEL,
  TASK_TYPES,
  type Priority,
  type Status,
  type TaskType,
} from '#lib/domain';
import { formatEstimate, parseEstimate } from '#lib/format';

import { PriorityGlyph } from './priority-badge';
import { StatusGlyph } from './status-badge';

const TYPE_ICON: Record<TaskType, LucideIcon> = {
  task: SquareCheckBigIcon,
  bug: BugIcon,
  improvement: WandSparklesIcon,
  research: FlaskConicalIcon,
  milestone: FlagTriangleRightIcon,
};

function TaskTypeIcon({ type, className, ...props }: ComponentProps<'svg'> & { type: TaskType }) {
  const Icon = TYPE_ICON[type];
  return <Icon aria-hidden className={cn('size-4 shrink-0 text-muted-foreground', className)} {...props} />;
}

function TaskTypeLabel({ type, className }: { type: TaskType; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm text-foreground', className)}>
      <TaskTypeIcon type={type} />
      {TASK_TYPE_LABEL[type]}
    </span>
  );
}

interface MenuProps<T> {
  value: T;
  onSelect: (value: T) => void;
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
  disabled?: boolean;
}

function StatusMenu({
  statuses,
  value,
  onSelect,
  children,
  align = 'start',
  disabled = false,
}: MenuProps<string> & { statuses: Status[] }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-56">
        {STATUS_GROUPS.map((group, index) => {
          const options = statuses.filter((status) => status.group === group);
          if (options.length === 0) return null;
          return (
            <DropdownMenuGroup key={group}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel>{STATUS_GROUP_LABEL[group]}</DropdownMenuLabel>
              {options.map((status) => (
                <DropdownMenuItem
                  key={status.id}
                  onSelect={() => {
                    onSelect(status.id);
                  }}
                >
                  <StatusGlyph group={status.group} color={status.color} />
                  <span className="flex-1 truncate">{status.name}</span>
                  {status.id === value ? <CheckIcon className="text-primary" /> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PriorityMenu({ value, onSelect, children, align = 'start', disabled = false }: MenuProps<Priority>) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-48">
        <DropdownMenuLabel>{m.tasks.priority}</DropdownMenuLabel>
        {PRIORITIES.map((priority) => (
          <DropdownMenuItem
            key={priority}
            onSelect={() => {
              onSelect(priority);
            }}
          >
            <PriorityGlyph priority={priority} />
            <span className="flex-1">{PRIORITY_LABEL[priority]}</span>
            {priority === value ? <CheckIcon className="text-primary" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function TypeMenu({ value, onSelect, children, align = 'start', disabled = false }: MenuProps<TaskType>) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={disabled}>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="w-48">
        <DropdownMenuLabel>{m.tasks.taskType}</DropdownMenuLabel>
        {TASK_TYPES.map((type) => (
          <DropdownMenuItem
            key={type}
            onSelect={() => {
              onSelect(type);
            }}
          >
            <TaskTypeIcon type={type} />
            <span className="flex-1">{TASK_TYPE_LABEL[type]}</span>
            {type === value ? <CheckIcon className="text-primary" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface DatePopoverProps {
  label: string;
  value: string | null;
  today: string;
  onChange: (value: string | null) => void;
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
}

function DatePopover({ label, value, today, onChange, children, align = 'start' }: DatePopoverProps) {
  return (
    <DatePicker label={label} value={value} today={today} onChange={onChange} align={align}>
      {children}
    </DatePicker>
  );
}

interface EstimatePopoverProps {
  value: number | null;
  onChange: (minutes: number | null) => void;
  children: ReactNode;
  align?: 'start' | 'center' | 'end';
}

function EstimatePopover({ value, onChange, children, align = 'start' }: EstimatePopoverProps) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const inputId = useId();
  const hintId = useId();

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setDraft(value === null ? '' : formatEstimate(value).replace(/\s+/g, ''));
      setInvalid(false);
    }
  }

  function commit() {
    if (draft.trim() === '') {
      onChange(null);
      setOpen(false);
      return;
    }
    const minutes = parseEstimate(draft.replace(/\s+/g, ''));
    if (minutes === null) {
      setInvalid(true);
      return;
    }
    onChange(minutes);
    setOpen(false);
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align={align} className="w-60">
        <form
          onSubmit={(event) => {
            event.preventDefault();
            commit();
          }}
        >
          <label htmlFor={inputId} className="text-xs font-semibold text-muted-foreground">
            {m.tasks.estimate}
          </label>
          <Input
            id={inputId}
            className="mt-1"
            placeholder={m.tasks.estimatePlaceholder}
            value={draft}
            aria-invalid={invalid || undefined}
            aria-describedby={hintId}
            onChange={(event) => {
              setDraft(event.target.value);
              setInvalid(false);
            }}
          />
          <p id={hintId} className={cn('mt-1.5 text-xs', invalid ? 'text-destructive' : 'text-muted-foreground')}>
            {invalid ? m.tasks.estimateInvalid : m.tasks.estimateEmptyHint}
          </p>
          <div className="mt-3 flex justify-end gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setOpen(false);
              }}
            >
              {m.common.cancel}
            </Button>
            <Button type="submit" size="sm">
              {m.common.save}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
}

export {
  DatePopover,
  EstimatePopover,
  PriorityMenu,
  StatusMenu,
  TaskTypeIcon,
  TaskTypeLabel,
  TypeMenu,
};
