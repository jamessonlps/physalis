import { m } from '@physalis/i18n';
import { cn } from 'cn';
import { ArrowLeftIcon, ArrowRightIcon, EllipsisIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useId, useState, type ComponentProps, type ReactNode, type Ref } from 'react';

import { Button } from '#components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '#components/dropdown-menu';
import { Input } from '#components/input';
import {
  CATEGORY_COLORS,
  CATEGORY_COLOR_LABEL,
  STATUS_GROUPS,
  STATUS_GROUP_LABEL,
  type BucketMark,
  type CategoryColor,
  type Status,
} from '#lib/domain';
import { focusRing } from '#lib/styles';
import {
  STATUS_GROUP_DEFAULT_COLOR,
  STATUS_LIMIT_MESSAGE,
  STATUS_NAME_MAX,
  lastInGroupReason,
  normalizeStatusName,
  statusLimitReached,
  statusNameError,
  type ListStatusItem,
  type StatusChanges,
} from '#lib/statuses';

import { BoardCardSkeleton } from './board-card';
import { BucketTitle } from './bucket-title';
import { CategoryDot } from './category-badge';
import { CategoryColorPicker } from './category-color-picker';
import { StatusGlyph } from './status-badge';

const GROUP_RULE = {
  'not-started': 'before:bg-status-not-started',
  active: 'before:bg-status-active',
  closed: 'before:bg-status-closed',
} as const;

const COLOR_RULE: Record<CategoryColor, string> = {
  gray: 'before:bg-category-gray',
  brown: 'before:bg-category-brown',
  orange: 'before:bg-category-orange',
  yellow: 'before:bg-category-yellow',
  green: 'before:bg-category-green',
  teal: 'before:bg-category-teal',
  blue: 'before:bg-category-blue',
  purple: 'before:bg-category-purple',
  pink: 'before:bg-category-pink',
  red: 'before:bg-category-red',
};

interface BoardColumnEditing {
  item: ListStatusItem;
  statuses: ListStatusItem[];
  busy?: boolean;
  canMoveLeft: boolean;
  canMoveRight: boolean;
  onUpdate: (changes: StatusChanges) => void;
  onMove: (step: -1 | 1) => void;
  onDelete: () => void;
  dragHandle?: ReactNode;
}

function StatusMenu({ editing, onRename }: { editing: BoardColumnEditing; onRename: () => void }) {
  const { item, statuses, busy = false } = editing;
  const blocked = lastInGroupReason(statuses, item.id);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" disabled={busy} aria-label={m.organize.columnActions({ name: item.name })}>
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onRename}>{m.lists.rename}</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>{m.organize.color}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              value={item.color}
              onValueChange={(value) => {
                const color = CATEGORY_COLORS.find((candidate) => candidate === value);
                if (color) editing.onUpdate({ color });
              }}
            >
              {CATEGORY_COLORS.map((color) => (
                <DropdownMenuRadioItem key={color} value={color}>
                  <CategoryDot color={color} />
                  {CATEGORY_COLOR_LABEL[color]}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger disabled={blocked !== null}>{m.organize.moveToGroup}</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {STATUS_GROUPS.filter((group) => group !== item.group).map((group) => (
              <DropdownMenuItem
                key={group}
                onSelect={() => {
                  editing.onUpdate({ group });
                }}
              >
                <StatusGlyph group={group} color={item.color} />
                {STATUS_GROUP_LABEL[group]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={!editing.canMoveLeft}
          onSelect={() => {
            editing.onMove(-1);
          }}
        >
          <ArrowLeftIcon />
          {m.organize.moveLeft}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!editing.canMoveRight}
          onSelect={() => {
            editing.onMove(1);
          }}
        >
          <ArrowRightIcon />
          {m.organize.moveRight}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" disabled={blocked !== null} onSelect={editing.onDelete}>
          <Trash2Icon />
          {m.organize.delete}
        </DropdownMenuItem>
        {blocked ? <DropdownMenuLabel className="max-w-56 font-normal text-pretty">{blocked}</DropdownMenuLabel> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RenameField({ editing, onClose }: { editing: BoardColumnEditing; onClose: () => void }) {
  const { item, statuses } = editing;
  const [draft, setDraft] = useState(item.name);
  const errorId = useId();
  const error = draft === item.name ? null : statusNameError(draft, statuses, item.id);

  function commit() {
    if (error !== null) return;
    const clean = normalizeStatusName(draft);
    if (clean !== item.name) editing.onUpdate({ name: clean });
    onClose();
  }

  return (
    <div className="min-w-0 flex-1">
      <Input
        autoFocus
        aria-label={m.organize.newNameOf({ name: item.name })}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        value={draft}
        maxLength={STATUS_NAME_MAX + 10}
        className="h-7 px-1.5 font-bold"
        onFocus={(event) => {
          event.target.select();
        }}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={() => {
          if (error === null) commit();
          else onClose();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      />
      {error ? (
        <p id={errorId} role="alert" className="absolute top-11 right-3 left-3 z-sticky rounded-md bg-popover px-2 py-1 text-xs text-destructive shadow-md">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface BoardColumnProps extends Omit<ComponentProps<'section'>, 'children'> {
  /** Column for a status. In boards grouped by another field, use `bucket`. */
  status?: Status;
  /** Column for a group of another field (priority, type, assignee, tag, dropdown). */
  bucket?: { key: string; label: string; mark: BucketMark };
  count: number;
  children?: ReactNode;
  /** Area where the cards are dropped; receives the drag target ref. */
  bodyRef?: Ref<HTMLDivElement>;
  /** A card is being dragged over this column. */
  isDropTarget?: boolean;
  /** Some card is being dragged on the board. */
  isDragging?: boolean;
  loading?: boolean;
  /** Creates a task already with the column's status. */
  onAddTask?: (title: string) => void;
  /** With this prop, the header gets the column menu (rename, color, group, position and delete). */
  editing?: BoardColumnEditing;
}

function BoardColumn({
  status,
  bucket,
  count,
  children,
  bodyRef,
  isDropTarget = false,
  isDragging = false,
  loading = false,
  onAddTask,
  editing,
  className,
  ...props
}: BoardColumnProps) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [renaming, setRenaming] = useState(false);
  const name = bucket?.label ?? status?.name ?? '';
  const headingId = `column-${bucket?.key ?? status?.id ?? ''}`;

  function submit() {
    const title = draft.trim();
    if (title !== '') onAddTask?.(title);
    setDraft('');
    setAdding(false);
  }

  return (
    <section
      data-slot="board-column"
      data-drop-target={isDropTarget || undefined}
      aria-labelledby={headingId}
      className={cn(
        'relative flex max-h-full w-board-column shrink-0 flex-col rounded-lg bg-muted',
        'before:absolute before:inset-x-3 before:top-0 before:h-0.5 before:rounded-full',
        status ? (status.color ? COLOR_RULE[status.color] : GROUP_RULE[status.group]) : 'before:bg-input',
        'transition duration-fast',
        'data-[drop-target]:bg-accent data-[drop-target]:ring-2 data-[drop-target]:ring-primary/35',
        className,
      )}
      {...props}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 px-3 select-none">
        {editing?.dragHandle}
        {status ? <StatusGlyph group={status.group} color={status.color} /> : null}
        {editing && renaming ? (
          <RenameField
            editing={editing}
            onClose={() => {
              setRenaming(false);
            }}
          />
        ) : (
          <h2 id={headingId} className="min-w-0 truncate text-sm font-bold text-foreground">
            {bucket ? <BucketTitle label={bucket.label} mark={bucket.mark} /> : name}
          </h2>
        )}
        {loading || renaming ? null : <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
        {renaming ? null : <span className="flex-1" />}
        {onAddTask ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.lists.addTaskIn({ name })}
            onClick={() => {
              setAdding(true);
            }}
          >
            <PlusIcon />
          </Button>
        ) : null}
        {editing && !renaming ? (
          <StatusMenu
            editing={editing}
            onRename={() => {
              setRenaming(true);
            }}
          />
        ) : null}
      </header>

      <div ref={bodyRef} className="flex min-h-24 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">
        {adding ? (
          <form
            className="rounded-lg border border-ring/60 bg-card p-2 shadow-sm"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Input
              autoFocus
              aria-label={m.lists.newTaskTitle}
              placeholder={m.lists.whatNeedsDoing}
              className="border-none px-1 shadow-none focus-visible:ring-0"
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setDraft('');
                  setAdding(false);
                }
              }}
            />
            <div className="mt-2 flex justify-end gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => {
                  setDraft('');
                  setAdding(false);
                }}
              >
                {m.common.cancel}
              </Button>
              <Button type="submit" size="xs">
                {m.lists.create}
              </Button>
            </div>
          </form>
        ) : null}

        {loading ? (
          <>
            <BoardCardSkeleton />
            <BoardCardSkeleton />
          </>
        ) : null}

        {!loading && count === 0 && !adding ? (
          <div
            className={cn(
              'flex h-20 items-center justify-center rounded-lg border border-dashed border-input text-xs text-muted-foreground',
              isDropTarget && 'border-primary/60 text-primary',
            )}
          >
            {isDragging ? m.lists.dropHere : m.lists.noTasks}
          </div>
        ) : null}

        {children}
      </div>
    </section>
  );
}

interface AddStatusColumnProps {
  statuses: ListStatusItem[];
  busy?: boolean;
  onCreate: (input: { name: string; color: CategoryColor; group: 'active' }) => void;
}

function AddStatusColumn({ statuses, busy = false, onCreate }: AddStatusColumnProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<CategoryColor>(STATUS_GROUP_DEFAULT_COLOR.active);
  const [touched, setTouched] = useState(false);
  const errorId = useId();
  const limit = statusLimitReached(statuses);
  const error = touched ? statusNameError(name, statuses) : null;

  function close() {
    setOpen(false);
    setName('');
    setTouched(false);
  }

  if (!open) {
    return (
      <div data-slot="add-status-column" className="w-board-column shrink-0">
        <button
          type="button"
          disabled={busy || limit}
          title={limit ? STATUS_LIMIT_MESSAGE : undefined}
          onClick={() => {
            setOpen(true);
          }}
          className={cn(
            'flex h-11 w-full cursor-pointer items-center gap-2 rounded-lg border border-dashed border-input px-3 text-sm font-semibold text-muted-foreground',
            'transition-colors duration-fast hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60',
            focusRing,
          )}
        >
          <PlusIcon aria-hidden className="size-4" />
          {m.organize.addStatus}
        </button>
      </div>
    );
  }

  return (
    <form
      data-slot="add-status-column"
      noValidate
      aria-label={m.organize.newStatus}
      className="flex w-board-column shrink-0 flex-col gap-3 self-start rounded-lg bg-muted p-3"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (statusNameError(name, statuses) !== null || limit) return;
        onCreate({ name: normalizeStatusName(name), color, group: 'active' });
        close();
      }}
    >
      <div className="flex flex-col gap-1">
        <Input
          autoFocus
          aria-label={m.organize.newStatusName}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          placeholder={m.organize.statusNamePlaceholder}
          value={name}
          disabled={busy}
          onChange={(event) => {
            setName(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            }
          }}
        />
        {error ? (
          <p id={errorId} role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">{m.organize.goesToEndOfActive}</p>
        )}
      </div>
      <CategoryColorPicker value={color} onChange={setColor} label={m.organize.newStatusColor} disabled={busy} className="justify-between gap-1" />
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="sm" variant="ghost" onClick={close}>
          {m.common.cancel}
        </Button>
        <Button type="submit" size="sm" loading={busy}>
          {m.organize.add}
        </Button>
      </div>
    </form>
  );
}

export { AddStatusColumn, BoardColumn, type AddStatusColumnProps, type BoardColumnEditing, type BoardColumnProps };
