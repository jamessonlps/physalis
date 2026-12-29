import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from 'cn';
import { ArrowLeftIcon, EllipsisIcon, GripVerticalIcon, PlusIcon, Trash2Icon, XIcon } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { m } from '@physalis/i18n';

import { Button } from '#components/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/dialog';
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
import { RadioGroup, RadioGroupItem } from '#components/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/select';
import { CATEGORY_COLOR_LABEL, STATUS_GROUPS, STATUS_GROUP_LABEL, type CategoryColor, type StatusGroup } from '#lib/domain';
import { focusRing } from '#lib/styles';
import {
  STATUSES_PER_LIST_MAX,
  STATUS_GROUP_DEFAULT_COLOR,
  STATUS_LIMIT_MESSAGE,
  STATUS_NAME_MAX,
  describeReplacementMove,
  lastInGroupReason,
  normalizeStatusName,
  previewReplacement,
  statusLimitReached,
  statusNameError,
  statusPlaceAt,
  statusUsageLabel,
  statusesOfGroup,
  type ListStatusItem,
  type StatusEditorOptions,
  type StatusReplaceSource,
  type StatusTemplate,
} from '#lib/statuses';

import { CategoryBadge } from './category-badge';
import { CategoryColorPicker } from './category-color-picker';
import { DeleteStatusDialog } from './delete-status-dialog';
import type {} from './dnd-kit-jsx';
import { StatusGlyph } from './status-badge';
import { StatusNotice } from './status-notice';

const GROUP_HINT: Record<StatusGroup, string> = {
  'not-started': m.organize.hintNotStarted,
  active: m.organize.hintActive,
  closed: m.organize.hintClosed,
};

function ColorButton({
  group,
  color,
  name,
  disabled,
  onChange,
}: {
  group: StatusGroup;
  color: CategoryColor;
  name: string;
  disabled: boolean;
  onChange: (color: CategoryColor) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={m.organize.colorOfIs({ name, color: CATEGORY_COLOR_LABEL[color] })}
          title={m.organize.changeColor}
          className={cn(
            'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md transition-colors duration-fast hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
            focusRing,
          )}
        >
          <StatusGlyph group={group} color={color} className="size-5" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto">
        <CategoryColorPicker
          value={color}
          label={m.organize.colorOf({ name })}
          onChange={(next) => {
            onChange(next);
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function StatusRow({
  status,
  statuses,
  busy,
  onRename,
  onColor,
  onMoveGroup,
  onDelete,
}: {
  status: ListStatusItem;
  statuses: ListStatusItem[];
  busy: boolean;
  onRename: (name: string) => void;
  onColor: (color: CategoryColor) => void;
  onMoveGroup: (group: StatusGroup) => void;
  onDelete: () => void;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: status.id });
  const [draft, setDraft] = useState<string | null>(null);
  const errorId = useId();
  const value = draft ?? status.name;
  const error = draft === null ? null : statusNameError(draft, statuses, status.id);
  const blocked = lastInGroupReason(statuses, status.id);

  function commit() {
    if (draft === null || error !== null) return;
    const clean = normalizeStatusName(draft);
    setDraft(null);
    if (clean !== status.name) onRename(clean);
  }

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      data-status-id={status.id}
      className="group/row flex flex-col rounded-md data-[dragging]:z-sticky data-[dragging]:bg-card data-[dragging]:shadow-md"
    >
      <div className="flex min-h-9 items-center gap-1 pr-1">
        <button
          ref={setActivatorNodeRef}
          type="button"
          {...attributes}
          {...listeners}
          disabled={busy}
          aria-roledescription={m.lists.dragHandle}
          aria-label={m.organize.moveStatus({ name: status.name })}
          className={cn(
            'flex size-6 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50',
            isDragging && 'cursor-grabbing',
            focusRing,
          )}
        >
          <GripVerticalIcon aria-hidden className="size-4" />
        </button>
        <ColorButton group={status.group} color={status.color} name={status.name} disabled={busy} onChange={onColor} />
        <Input
          aria-label={m.organize.statusNameOf({ name: status.name })}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          data-draft={draft !== null || undefined}
          value={value}
          disabled={busy}
          maxLength={STATUS_NAME_MAX + 10}
          className="h-7 flex-1 border-transparent bg-transparent px-1.5 font-semibold shadow-none hover:border-input focus-visible:bg-card"
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onBlur={() => {
            if (error === null) commit();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              commit();
            }
            if (event.key === 'Escape' && draft !== null) {
              event.preventDefault();
              event.stopPropagation();
              setDraft(null);
            }
          }}
        />
        <span className="hidden w-44 shrink-0 truncate text-right text-xs text-muted-foreground tabular-nums sm:block">{statusUsageLabel(status)}</span>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" disabled={busy} aria-label={m.organize.statusActions({ name: status.name })}>
              <EllipsisIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuSub>
              <DropdownMenuSubTrigger disabled={blocked !== null}>{m.organize.moveToGroup}</DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {STATUS_GROUPS.filter((group) => group !== status.group).map((group) => (
                  <DropdownMenuItem
                    key={group}
                    onSelect={() => {
                      onMoveGroup(group);
                    }}
                  >
                    <StatusGlyph group={group} color={status.color} />
                    {STATUS_GROUP_LABEL[group]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            <DropdownMenuItem variant="destructive" disabled={blocked !== null} onSelect={onDelete}>
              <Trash2Icon />
              {m.organize.delete}
            </DropdownMenuItem>
            {blocked ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="max-w-56 font-normal text-pretty">{blocked}</DropdownMenuLabel>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="pb-1 pl-15 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function AddStatusRow({
  group,
  statuses,
  busy,
  onCreate,
}: {
  group: StatusGroup;
  statuses: ListStatusItem[];
  busy: boolean;
  onCreate: (input: { name: string; color: CategoryColor; group: StatusGroup }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [color, setColor] = useState<CategoryColor>(STATUS_GROUP_DEFAULT_COLOR[group]);
  const [touched, setTouched] = useState(false);
  const errorId = useId();
  const limit = statusLimitReached(statuses);
  const error = touched ? statusNameError(name, statuses) : null;

  function cancel() {
    setOpen(false);
    setName('');
    setTouched(false);
  }

  if (!open) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="w-fit text-muted-foreground"
        disabled={busy || limit}
        title={limit ? STATUS_LIMIT_MESSAGE : undefined}
        onClick={() => {
          setOpen(true);
        }}
      >
        <PlusIcon />
        {m.organize.addStatus}
      </Button>
    );
  }

  return (
    <form
      noValidate
      className="flex flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        setTouched(true);
        if (statusNameError(name, statuses) !== null || limit) return;
        onCreate({ name: normalizeStatusName(name), color, group });
        setName('');
        setTouched(false);
      }}
    >
      <div className="flex min-h-9 items-center gap-1 pl-7">
        <ColorButton group={group} color={color} name={m.organize.colorOfNewStatus} disabled={busy} onChange={setColor} />
        <Input
          autoFocus
          aria-label={m.organize.newStatusIn({ group: STATUS_GROUP_LABEL[group] })}
          aria-describedby={error ? errorId : undefined}
          aria-invalid={error ? true : undefined}
          placeholder={m.organize.statusNamePlaceholder}
          data-draft
          value={name}
          disabled={busy}
          className="h-7 flex-1 px-1.5"
          onChange={(event) => {
            setName(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              cancel();
            }
          }}
        />
        <Button type="submit" size="sm" loading={busy} disabled={limit}>
          {m.organize.add}
        </Button>
        <Button type="button" variant="ghost" size="icon-xs" aria-label={m.organize.cancelNewStatus} onClick={cancel}>
          <XIcon />
        </Button>
      </div>
      {error ? (
        <p id={errorId} role="alert" className="pl-15 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

function GroupSection({
  group,
  editor,
  onDelete,
}: {
  group: StatusGroup;
  editor: StatusEditorOptions;
  onDelete: (status: ListStatusItem) => void;
}) {
  const { statuses, busy = false } = editor;
  const items = statusesOfGroup(statuses, group);
  const ids = items.map((item) => item.id);
  const headingId = useId();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );
  const nameOf = (id: string | number) => items.find((item) => item.id === String(id))?.name ?? String(id);
  const positionOf = (id: string | number) => m.lists.optionPosition({ position: String(ids.indexOf(String(id)) + 1), total: String(ids.length) });
  const announcements: Announcements = {
    onDragStart: ({ active }) => m.organize.pickedStatus({ name: nameOf(active.id), position: positionOf(active.id) }),
    onDragOver: ({ active, over }) => (over ? m.lists.isAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.outOfList({ name: nameOf(active.id) })),
    onDragEnd: ({ active, over }) => (over ? m.lists.droppedAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.backInPlace({ name: nameOf(active.id) })),
    onDragCancel: ({ active }) => m.lists.dragCanceled({ name: nameOf(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over) return;
    const place = statusPlaceAt(ids, String(active.id), ids.indexOf(String(over.id)));
    if (place) editor.onReorder(String(active.id), place);
  }

  return (
    <section aria-labelledby={headingId} data-group={group} className="flex flex-col gap-1.5">
      <header className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 px-1">
        <h3 id={headingId} className="flex items-center gap-1.5 text-sm font-bold text-foreground">
          <StatusGlyph group={group} />
          {STATUS_GROUP_LABEL[group]}
          <span className="font-normal text-muted-foreground tabular-nums">{items.length}</span>
        </h3>
        <p className="text-xs text-muted-foreground">{GROUP_HINT[group]}</p>
      </header>
      <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-card p-1.5">
        {items.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">{m.organize.noStatusInGroup}</p> : null}
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable: m.lists.sortInstructions,
            },
          }}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col">
              {items.map((status) => (
                <StatusRow
                  key={status.id}
                  status={status}
                  statuses={statuses}
                  busy={busy}
                  onRename={(name) => {
                    editor.onUpdate(status.id, { name });
                  }}
                  onColor={(color) => {
                    editor.onUpdate(status.id, { color });
                  }}
                  onMoveGroup={(next) => {
                    editor.onUpdate(status.id, { group: next });
                  }}
                  onDelete={() => {
                    onDelete(status);
                  }}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
        <AddStatusRow group={group} statuses={statuses} busy={busy} onCreate={editor.onCreate} />
      </div>
    </section>
  );
}

function TemplatePreview({ statuses }: { statuses: StatusTemplate['statuses'] }) {
  return (
    <div className="mt-1.5 flex flex-wrap gap-1">
      {statuses.map((status) => (
        <CategoryBadge key={`${status.group}:${status.name}`} color={status.color}>
          {status.name}
        </CategoryBadge>
      ))}
    </div>
  );
}

const CHOICE_LIST = '__list';

function choiceOf(source: StatusReplaceSource | undefined): string {
  if (!source) return '';
  return source.kind === 'template' ? source.templateId : CHOICE_LIST;
}

function ReplacePanel({
  editor,
  defaultSource,
  onBack,
}: {
  editor: StatusEditorOptions;
  defaultSource: StatusReplaceSource | undefined;
  onBack: () => void;
}) {
  const { statuses, templates, lists, busy = false } = editor;
  const [choice, setChoice] = useState(choiceOf(defaultSource));
  const [listId, setListId] = useState(defaultSource?.kind === 'list' ? defaultSource.listId : '');
  const template = templates.find((item) => item.id === choice);
  const fromList = choice === CHOICE_LIST;
  const list = lists.find((item) => item.id === listId);
  const set = template?.statuses ?? (fromList ? list?.statuses : undefined);
  const preview = set ? previewReplacement(statuses, set) : null;
  const source: StatusReplaceSource | null = template ? { kind: 'template', templateId: template.id } : fromList && list ? { kind: 'list', listId: list.id } : null;
  const canApply = source !== null && (preview === null || preview.ok) && !busy;

  return (
    <>
      <RadioGroup value={choice} onValueChange={setChoice} aria-label={m.organize.sourceChoice} className="gap-2">
        {templates.map((item) => (
          <label
            key={item.id}
            className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors duration-fast hover:bg-accent/40 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/6"
          >
            <RadioGroupItem value={item.id} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-foreground">{item.name}</span>
              <TemplatePreview statuses={item.statuses} />
            </span>
          </label>
        ))}
        {lists.length > 0 ? (
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-card p-3 transition-colors duration-fast hover:bg-accent/40 has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-primary/6">
            <RadioGroupItem value={CHOICE_LIST} className="mt-0.5" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold text-foreground">{m.organize.copyFromList}</span>
              <span className="block text-xs text-muted-foreground">{m.organize.copyFromListHint}</span>
              {fromList ? (
                <Select value={listId} onValueChange={setListId}>
                  <SelectTrigger size="sm" aria-label={m.organize.sourceList} className="mt-2 w-full max-w-sm">
                    <SelectValue placeholder={m.organize.chooseList} />
                  </SelectTrigger>
                  <SelectContent>
                    {lists.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        <span className="truncate">{item.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{item.path}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
              {fromList && list ? <TemplatePreview statuses={list.statuses} /> : null}
            </span>
          </label>
        ) : null}
      </RadioGroup>

      {preview && !preview.ok ? (
        <StatusNotice tone="warning" title={fromList ? m.organize.copyNotPossible : m.organize.templateNotPossible}>
          {m.organize.blockedNothingChanged({ reason: preview.reason })}
        </StatusNotice>
      ) : null}
      {preview?.ok ? (
        <div className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/50 p-3 text-sm" aria-live="polite">
          <p className="font-bold text-foreground">{m.organize.whatChanges}</p>
          {preview.moves.length === 0 ? (
            <p className="text-muted-foreground">{m.organize.noTaskChangesStatus}</p>
          ) : (
            <ul className="flex flex-col gap-0.5 text-foreground">
              {preview.moves.map((move) => (
                <li key={move.from.id}>{m.organize.sentence({ text: describeReplacementMove(move) })}</li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground tabular-nums">
            {m.organize.keptAndRemoved({ kept: preview.kept.length, removed: preview.removed.length })}
          </p>
        </div>
      ) : null}
      {fromList && !list ? (
        <p className="rounded-lg border border-border bg-muted/50 p-3 text-sm text-pretty text-muted-foreground" aria-live="polite">
          {m.organize.chooseListToSee}
        </p>
      ) : null}

      <DialogFooter>
        <Button variant="ghost" onClick={onBack} disabled={busy}>
          {m.common.cancel}
        </Button>
        <Button
          loading={busy}
          disabled={!canApply}
          onClick={() => {
            if (!source) return;
            editor.onReplace(source);
            onBack();
          }}
        >
          {fromList ? m.organize.copyStatuses : m.organize.applyTemplate}
        </Button>
      </DialogFooter>
    </>
  );
}

interface StatusEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editor: StatusEditorOptions;
  defaultView?: 'edit' | 'replace';
  defaultSource?: StatusReplaceSource;
}

function EditorBody({
  editor,
  defaultView,
  defaultSource,
}: {
  editor: StatusEditorOptions;
  defaultView: 'edit' | 'replace';
  defaultSource: StatusReplaceSource | undefined;
}) {
  const [view, setView] = useState(defaultView);
  const [deleting, setDeleting] = useState<ListStatusItem | null>(null);
  const { statuses, busy = false, error = null } = editor;

  return (
    <>
      {view === 'replace' ? (
        <Button
          autoFocus
          variant="ghost"
          size="sm"
          className="-mt-1 -ml-2 w-fit text-muted-foreground"
          disabled={busy}
          onClick={() => {
            setView('edit');
          }}
        >
          <ArrowLeftIcon />
          {m.organize.backToStatuses}
        </Button>
      ) : null}
      <DialogHeader>
        <DialogTitle>{view === 'replace' ? m.organize.replaceTitle : m.organize.listStatuses}</DialogTitle>
        <DialogDescription>
          {view === 'replace'
            ? m.organize.replaceDescription
            : m.organize.editDescription}
        </DialogDescription>
      </DialogHeader>

      {error ? (
        <StatusNotice tone="error" title={m.organize.changeNotSaved}>
          {error}
        </StatusNotice>
      ) : null}

      {view === 'edit' ? (
        <>
          <div className="flex flex-col gap-4" aria-busy={busy || undefined}>
            {STATUS_GROUPS.map((group) => (
              <GroupSection key={group} group={group} editor={editor} onDelete={setDeleting} />
            ))}
          </div>
          <DialogFooter className="items-center sm:justify-between">
            <div className="flex flex-col items-start gap-0.5">
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setView('replace');
                }}
              >
                {m.organize.replaceTitle}
              </Button>
              <span className="text-xs text-muted-foreground tabular-nums">
                {m.organize.statusCountOfMax({ count: statuses.length, max: STATUSES_PER_LIST_MAX })}
              </span>
            </div>
            <DialogClose asChild>
              <Button>{m.organize.done}</Button>
            </DialogClose>
          </DialogFooter>
        </>
      ) : (
        <ReplacePanel
          editor={editor}
          defaultSource={defaultSource}
          onBack={() => {
            setView('edit');
          }}
        />
      )}

      <DeleteStatusDialog
        status={deleting}
        statuses={statuses}
        busy={busy}
        error={null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        onConfirm={(target) => {
          if (deleting) editor.onDelete(deleting.id, target);
          setDeleting(null);
        }}
      />
    </>
  );
}

function StatusEditorDialog({ open, onOpenChange, editor, defaultView = 'edit', defaultSource }: StatusEditorDialogProps) {
  const content = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={content}
        className="max-w-2xl"
        onEscapeKeyDown={(event) => {
          if (event.target instanceof HTMLElement && event.target.dataset['draft'] !== undefined) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus();
        }}
      >
        <EditorBody editor={editor} defaultView={defaultView} defaultSource={defaultSource} />
      </DialogContent>
    </Dialog>
  );
}

export { StatusEditorDialog, type StatusEditorDialogProps };
