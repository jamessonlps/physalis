import { cn } from 'cn';
import {
  ArchiveIcon,
  CalendarIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  FolderInputIcon,
  FlagIcon,
  MoreHorizontalIcon,
  SlidersHorizontalIcon,
  TagIcon,
  UserRoundIcon,
  XIcon,
} from 'lucide-react';
import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '#components/command';
import { ConfirmDialog } from '#components/confirm-dialog';
import { DatePicker } from '#components/date-picker';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import { Popover, PopoverContent, PopoverTrigger } from '#components/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/tabs';
import { TOAST_OFFSET_BOTTOM_VAR } from '#components/toast';
import {
  BULK_CONFIRM_FROM,
  PRIORITIES,
  PRIORITY_LABEL,
  STATUS_GROUP_LABEL,
  STATUS_GROUPS,
  TASK_TYPE_LABEL,
  TASK_TYPES,
  type Actor,
  type BulkChange,
  type CustomFieldDef,
  type Status,
  type Tag,
} from '#lib/domain';
import { parseNumber } from '#lib/format';
import { focusRing } from '#lib/styles';

import { ActorAvatar } from './actor-avatar';
import { CategoryBadge } from './category-badge';
import { PriorityGlyph } from './priority-badge';
import { StatusGlyph } from './status-badge';
import { TagChip } from './tag-chip';
import { TaskTypeIcon } from './task-fields';

type BulkMenu = 'status' | 'priority' | 'dates' | 'tags' | 'fields' | 'more';

interface BulkActionBarProps {
  /** How many tasks are selected. */
  count: number;
  /** List status; in selections from a single list only. */
  statuses: Status[];
  tags?: Tag[];
  /** Custom fields active in the list. */
  fields?: CustomFieldDef[];
  /** Who can be the assignee. */
  people?: Actor[];
  today: string;
  /** Applies the change to the selected tasks; the data layer checks each one's revision. */
  onChange: (change: BulkChange) => void;
  /** Opens the move flow for the selected tasks (with their subtasks). */
  onMove: () => void;
  onArchive: () => void;
  /** Clears the selection. */
  onClear: () => void;
  /** From how many tasks the action asks for confirmation. */
  confirmFrom?: number;
  /** Menu open on mount (for stories). */
  defaultMenu?: BulkMenu;
}

interface PendingAction {
  title: string;
  confirmLabel: string;
  run: () => void;
}

const barButton = cn(
  'text-background hover:bg-background/15 hover:text-background aria-expanded:bg-background/15 data-[state=open]:bg-background/15',
);

function BarButton({
  icon,
  label,
  short,
  ...props
}: ComponentProps<typeof Button> & { icon: ReactNode; label: string; short?: string }) {
  return (
    <Button variant="ghost" size="sm" className={cn(barButton, 'shrink-0 px-2 sm:px-2.5')} aria-label={label} {...props}>
      {icon}
      <span className="hidden sm:inline">{short ?? label}</span>
    </Button>
  );
}

function FieldValueEditor({
  field,
  today,
  onApply,
}: {
  field: CustomFieldDef;
  today: string;
  onApply: (value: string | number | null) => void;
}) {
  const [draft, setDraft] = useState('');
  if (field.type === 'dropdown') {
    return (
      <Command label={m.organize.valueOfField({ name: field.name })}>
        <CommandInput placeholder={m.organize.searchIn({ name: field.name })} />
        <CommandList>
          <CommandEmpty>{m.organize.noneByName}</CommandEmpty>
          <CommandGroup>
            {field.options.map((option) => (
              <CommandItem
                key={option.id}
                value={option.label}
                onSelect={() => {
                  onApply(option.id);
                }}
              >
                <CategoryBadge color={option.color}>{option.label}</CategoryBadge>
              </CommandItem>
            ))}
            <CommandItem
              value={m.organize.clearValueSearch}
              onSelect={() => {
                onApply(null);
              }}
            >
              <span className="text-muted-foreground">{m.organize.clearValue}</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    );
  }
  if (field.type === 'date') {
    return (
      <div className="flex flex-col gap-2 p-3">
        <DatePicker label={field.name} value={null} today={today} onChange={onApply} placeholder={m.organize.chooseDate} />
      </div>
    );
  }
  const numeric = field.type === 'number';
  const parsed = numeric ? parseNumber(draft) : null;
  const valid = draft.trim() !== '' && (!numeric || parsed !== null);
  return (
    <form
      className="flex flex-col gap-2 p-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onApply(numeric ? parsed : draft.trim());
      }}
    >
      <Input
        autoFocus
        aria-label={m.organize.valueOfField({ name: field.name })}
        inputMode={numeric ? 'decimal' : 'text'}
        placeholder={numeric ? m.organize.numberValuePlaceholder : m.organize.textValuePlaceholder}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <div className="flex justify-between gap-2">
        <Button type="button" variant="ghost" size="xs" onClick={() => { onApply(null); }}>
          {m.organize.clearValue}
        </Button>
        <Button type="submit" size="xs" disabled={!valid}>
          {m.organize.apply}
        </Button>
      </div>
    </form>
  );
}

const TOAST_GAP_PX = 8;

function useToastsAboveBar() {
  const barRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    if (bar === null) return undefined;
    const root = document.documentElement;
    const update = () => {
      const above = window.innerHeight - bar.getBoundingClientRect().top;
      if (above > 0) root.style.setProperty(TOAST_OFFSET_BOTTOM_VAR, `${String(Math.ceil(above) + TOAST_GAP_PX)}px`);
      else root.style.removeProperty(TOAST_OFFSET_BOTTOM_VAR);
    };
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        update();
      });
    };
    update();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    observer?.observe(bar);
    const around = bar.parentElement?.parentElement;
    if (around) observer?.observe(around);
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('scroll', schedule, { capture: true });
      window.removeEventListener('resize', schedule);
      root.style.removeProperty(TOAST_OFFSET_BOTTOM_VAR);
    };
  }, []);
  return barRef;
}

function BulkActionBar({
  count,
  statuses,
  tags = [],
  fields = [],
  people = [],
  today,
  onChange,
  onMove,
  onArchive,
  onClear,
  confirmFrom = BULK_CONFIRM_FROM,
  defaultMenu,
}: BulkActionBarProps) {
  const [open, setOpen] = useState<BulkMenu | null>(defaultMenu ?? null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [fieldId, setFieldId] = useState<string | null>(null);

  function act(action: PendingAction) {
    setOpen(null);
    if (count >= confirmFrom) setPending(action);
    else action.run();
  }

  function toggle(menu: BulkMenu) {
    return (next: boolean) => {
      setOpen(next ? menu : null);
      if (menu === 'fields' && !next) setFieldId(null);
    };
  }

  const field = fields.find((item) => item.id === fieldId);
  const barRef = useToastsAboveBar();

  return (
    <>
      <div
        role="toolbar"
        aria-label={m.organize.bulkActions}
        data-slot="bulk-action-bar"
        className="pointer-events-none sticky bottom-4 z-sticky mx-auto flex w-full max-w-4xl px-0"
      >
        <div
          ref={barRef}
          className="pointer-events-auto flex w-full min-w-0 items-center gap-1 rounded-xl bg-foreground p-1.5 text-background shadow-lg"
        >
          <div className="flex shrink-0 items-center gap-1 pr-1 pl-2">
            <span className="text-sm font-semibold tabular-nums" aria-live="polite">
              {count}
              <span className="hidden sm:inline">{m.organize.selectedSuffix({ count })}</span>
              <span className="sr-only">{m.organize.selectedForReader({ count })}</span>
            </span>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={m.organize.clearSelection}
              className={cn(barButton, 'shrink-0')}
              onClick={onClear}
            >
              <XIcon />
            </Button>
          </div>
          <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-background/25" />
          <div className="flex min-w-0 flex-1 items-center gap-0.5 flex-wrap">
            <Popover open={open === 'status'} onOpenChange={toggle('status')}>
              <PopoverTrigger asChild>
                <BarButton icon={<CircleDashedIcon />} label={m.organize.status} />
              </PopoverTrigger>
              <PopoverContent side="top" align="start" className="w-64 p-0">
                <Tabs defaultValue="status">
                  <TabsList className="mx-2 mt-2 flex w-auto">
                    <TabsTrigger value="status" className="flex-1">
                      {m.organize.status}
                    </TabsTrigger>
                    <TabsTrigger value="type" className="flex-1">
                      {m.organize.taskType}
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent value="status">
                    <Command label={m.organize.status}>
                      <CommandInput placeholder={m.organize.searchStatus} />
                      <CommandList className="max-h-64">
                        <CommandEmpty>{m.organize.noStatusFound}</CommandEmpty>
                        {STATUS_GROUPS.map((group) => {
                          const inGroup = statuses.filter((status) => status.group === group);
                          return inGroup.length === 0 ? null : (
                            <CommandGroup key={group} heading={STATUS_GROUP_LABEL[group]}>
                              {inGroup.map((status) => (
                                <CommandItem
                                  key={status.id}
                                  value={status.name}
                                  onSelect={() => {
                                    act({
                                      title: m.organize.changeStatusTitle({ count, name: status.name }),
                                      confirmLabel: m.organize.changeStatus,
                                      run: () => {
                                        onChange({ patch: { statusId: status.id } });
                                      },
                                    });
                                  }}
                                >
                                  <StatusGlyph group={status.group} color={status.color} />
                                  {status.name}
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          );
                        })}
                      </CommandList>
                    </Command>
                  </TabsContent>
                  <TabsContent value="type">
                    <Command label={m.organize.taskType}>
                      <CommandList className="max-h-64">
                        <CommandGroup>
                          {TASK_TYPES.map((type) => (
                            <CommandItem
                              key={type}
                              value={TASK_TYPE_LABEL[type]}
                              onSelect={() => {
                                act({
                                  title: m.organize.changeTypeTitle({ count, name: TASK_TYPE_LABEL[type] }),
                                  confirmLabel: m.organize.changeType,
                                  run: () => {
                                    onChange({ patch: { type } });
                                  },
                                });
                              }}
                            >
                              <TaskTypeIcon type={type} />
                              {TASK_TYPE_LABEL[type]}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  </TabsContent>
                </Tabs>
              </PopoverContent>
            </Popover>

            <DropdownMenu open={open === 'priority'} onOpenChange={toggle('priority')}>
              <DropdownMenuTrigger asChild>
                <BarButton icon={<FlagIcon />} label={m.organize.priority} />
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" className="min-w-48">
                <DropdownMenuLabel>{m.organize.setPriority}</DropdownMenuLabel>
                {PRIORITIES.map((priority) => (
                  <DropdownMenuItem
                    key={priority}
                    onSelect={() => {
                      act({
                        title: m.organize.changePriorityTitle({ count, name: PRIORITY_LABEL[priority] }),
                        confirmLabel: m.organize.changePriority,
                        run: () => {
                          onChange({ patch: { priority } });
                        },
                      });
                    }}
                  >
                    <PriorityGlyph priority={priority} />
                    {PRIORITY_LABEL[priority]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <Popover open={open === 'dates'} onOpenChange={toggle('dates')}>
              <PopoverTrigger asChild>
                <BarButton icon={<CalendarIcon />} label={m.organize.dates} />
              </PopoverTrigger>
              <PopoverContent side="top" align="start" className="w-72">
                <div className="flex flex-col gap-3">
                  {(
                    [
                      { key: 'startDate', label: m.organize.startDate, of: m.organize.startDateOf, title: m.organize.changeStartDateTitle },
                      { key: 'dueDate', label: m.organize.dueDate, of: m.organize.dueDateOf, title: m.organize.changeDueDateTitle },
                    ] as const
                  ).map((item) => (
                    <div key={item.key} className="flex flex-col gap-1.5">
                      <span className="text-xs font-semibold text-muted-foreground">{item.label}</span>
                      <DatePicker
                        label={item.of({ count })}
                        value={null}
                        today={today}
                        placeholder={m.organize.chooseDate}
                        onChange={(value) => {
                          act({
                            title: item.title({ count }),
                            confirmLabel: m.organize.changeDate,
                            run: () => {
                              onChange({ patch: { [item.key]: value } });
                            },
                          });
                        }}
                      />
                    </div>
                  ))}
                  <p className="text-xs text-muted-foreground">{m.organize.noDateHint}</p>
                </div>
              </PopoverContent>
            </Popover>

            {tags.length > 0 ? (
              <Popover open={open === 'tags'} onOpenChange={toggle('tags')}>
                <PopoverTrigger asChild>
                  <BarButton icon={<TagIcon />} label={m.organize.tags} />
                </PopoverTrigger>
                <PopoverContent side="top" align="start" className="w-64 p-0">
                  <Tabs defaultValue="add">
                    <TabsList className="mx-2 mt-2 flex w-auto">
                      <TabsTrigger value="add" className="flex-1">
                        {m.organize.addAction}
                      </TabsTrigger>
                      <TabsTrigger value="remove" className="flex-1">
                        {m.organize.removeAction}
                      </TabsTrigger>
                    </TabsList>
                    {(['add', 'remove'] as const).map((mode) => (
                      <TabsContent key={mode} value={mode}>
                        <Command label={mode === 'add' ? m.organize.addTag : m.organize.removeTagAction}>
                          <CommandInput placeholder={m.organize.searchTag} />
                          <CommandList className="max-h-64">
                            <CommandEmpty>{m.organize.noTagFound}</CommandEmpty>
                            <CommandGroup>
                              {tags.map((tag) => (
                                <CommandItem
                                  key={tag.id}
                                  value={tag.name}
                                  onSelect={() => {
                                    act({
                                      title:
                                        mode === 'add'
                                          ? m.organize.addTagTitle({ name: tag.name, count })
                                          : m.organize.removeTagTitle({ name: tag.name, count }),
                                      confirmLabel: mode === 'add' ? m.organize.addTag : m.organize.removeTagAction,
                                      run: () => {
                                        onChange({ patch: {}, ...(mode === 'add' ? { addTagIds: [tag.id] } : { removeTagIds: [tag.id] }) });
                                      },
                                    });
                                  }}
                                >
                                  <TagChip tag={tag} />
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          </CommandList>
                        </Command>
                      </TabsContent>
                    ))}
                  </Tabs>
                </PopoverContent>
              </Popover>
            ) : null}

            {fields.length > 0 ? (
              <Popover open={open === 'fields'} onOpenChange={toggle('fields')}>
                <PopoverTrigger asChild>
                  <BarButton icon={<SlidersHorizontalIcon />} label={m.organize.customFields} short={m.organize.fieldsShort} />
                </PopoverTrigger>
                <PopoverContent side="top" align="start" className="w-64 p-0">
                  {field ? (
                    <div className="flex flex-col">
                      <button
                        type="button"
                        className={cn('flex h-9 items-center gap-1.5 border-b border-border px-3 text-left text-sm font-semibold', focusRing)}
                        onClick={() => {
                          setFieldId(null);
                        }}
                      >
                        <ChevronDownIcon aria-hidden className="size-4 rotate-90 text-muted-foreground" />
                        {field.name}
                      </button>
                      <FieldValueEditor
                        field={field}
                        today={today}
                        onApply={(value) => {
                          act({
                            title: m.organize.changeFieldTitle({ name: field.name, count }),
                            confirmLabel: m.organize.changeField,
                            run: () => {
                              onChange({ patch: { fields: { [field.id]: value } } });
                            },
                          });
                        }}
                      />
                    </div>
                  ) : (
                    <Command label={m.organize.customField}>
                      <CommandInput placeholder={m.organize.searchField} />
                      <CommandList className="max-h-64">
                        <CommandEmpty>{m.organize.noFieldFound}</CommandEmpty>
                        <CommandGroup heading={m.organize.setValueOf}>
                          {fields.map((item) => (
                            <CommandItem
                              key={item.id}
                              value={item.name}
                              onSelect={() => {
                                setFieldId(item.id);
                              }}
                            >
                              {item.name}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      </CommandList>
                    </Command>
                  )}
                </PopoverContent>
              </Popover>
            ) : null}

            <BarButton icon={<FolderInputIcon />} label={m.organize.move} onClick={onMove} />
            <BarButton
              icon={<ArchiveIcon />}
              label={m.organize.archive}
              onClick={() => {
                act({
                  title: m.organize.archiveTitle({ count }),
                  confirmLabel: m.organize.archiveTasks,
                  run: onArchive,
                });
              }}
            />

            {people.length > 0 ? (
              <DropdownMenu open={open === 'more'} onOpenChange={toggle('more')}>
                <DropdownMenuTrigger asChild>
                  <BarButton icon={<MoreHorizontalIcon />} label={m.organize.more} />
                </DropdownMenuTrigger>
                <DropdownMenuContent side="top" align="end" className="min-w-52">
                  <DropdownMenuLabel>{m.organize.setOrChange}</DropdownMenuLabel>
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger>
                      <UserRoundIcon />
                      {m.organize.assignee}
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="min-w-48">
                      {people.map((person) => (
                        <DropdownMenuItem
                          key={person.id}
                          onSelect={() => {
                            act({
                              title: person.isCurrentUser ? m.organize.assignYouTitle({ count }) : m.organize.assignTitle({ name: person.name, count }),
                              confirmLabel: m.organize.setAssignee,
                              run: () => {
                                onChange({ patch: { assigneeId: person.id } });
                              },
                            });
                          }}
                        >
                          <ActorAvatar actor={person} size="xs" withTooltip={false} />
                          {person.isCurrentUser ? m.organize.you : person.name}
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        onSelect={() => {
                          act({
                            title: m.organize.unassignTitle({ count }),
                            confirmLabel: m.organize.unassign,
                            run: () => {
                              onChange({ patch: { assigneeId: null } });
                            },
                          });
                        }}
                      >
                        {m.organize.noAssignee}
                      </DropdownMenuItem>
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>
        </div>
      </div>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(next) => {
          if (!next) setPending(null);
        }}
        title={pending?.title ?? ''}
        description={m.organize.confirmDescription({ count })}
        confirmLabel={pending?.confirmLabel ?? m.organize.confirm}
        cancelLabel={m.organize.back}
        tone="default"
        onConfirm={() => {
          pending?.run();
          setPending(null);
        }}
      />
    </>
  );
}

export { BulkActionBar, type BulkActionBarProps };
