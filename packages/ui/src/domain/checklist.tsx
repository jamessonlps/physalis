import { m } from '@physalis/i18n';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from 'cn';
import { GripVerticalIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '#components/button';
import { Checkbox } from '#components/checkbox';
import { ConfirmDialog } from '#components/confirm-dialog';
import { Input } from '#components/input';
import { Progress } from '#components/progress';
import type { ChecklistEdit, ChecklistItem, TaskChecklist as ChecklistData } from '#lib/domain';
import { focusRing } from '#lib/styles';

import type {} from './dnd-kit-jsx';

interface ChecklistProps {
  checklist: ChecklistData;
  /** Every change goes out through here; without this function, the checklist is read-only. */
  onEdit?: (edit: ChecklistEdit) => void;
  className?: string;
}

const iconButton = cn(
  'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast',
  'group-hover/item:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100',
  focusRing,
);

function ItemText({
  item,
  editable,
  onRename,
}: {
  item: ChecklistItem;
  editable: boolean;
  onRename: (text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(item.text);

  function commit() {
    const text = draft.trim();
    if (text !== '' && text !== item.text) onRename(text);
    setEditing(false);
  }

  if (editing) {
    return (
      <Input
        autoFocus
        aria-label={m.tasks.renameItem({ text: item.text })}
        className="h-7 flex-1"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }

  const text = (
    <span
      className={cn(
        'min-w-0 flex-1 text-left text-sm break-words',
        item.done ? 'text-muted-foreground line-through decoration-muted-foreground/50' : 'text-foreground',
      )}
    >
      {item.text}
    </span>
  );
  if (!editable) return text;
  return (
    <button
      type="button"
      title={m.tasks.clickToRename}
      onClick={() => {
        setDraft(item.text);
        setEditing(true);
      }}
      className={cn('flex min-w-0 flex-1 cursor-text rounded-xs py-1', focusRing)}
    >
      {text}
    </button>
  );
}

function Item({
  item,
  checklistTitle,
  editable,
  onEdit,
}: {
  item: ChecklistItem;
  checklistTitle: string;
  editable: boolean;
  onEdit?: ((edit: ChecklistEdit) => void) | undefined;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: !editable,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      className="group/item relative flex min-h-9 items-center gap-2 border-b border-border pr-1 pl-1 last:border-b-0 data-[dragging]:z-sticky data-[dragging]:rounded-md data-[dragging]:border-transparent data-[dragging]:bg-card data-[dragging]:shadow-lg"
    >
      {editable ? (
        <button
          ref={setActivatorNodeRef}
          type="button"
          data-slot="drag-handle"
          {...attributes}
          {...listeners}
          aria-roledescription={m.tasks.dragHandle}
          aria-label={m.tasks.moveItem({ text: item.text })}
          className={cn(iconButton, 'w-5 cursor-grab data-[dragging]:cursor-grabbing', isDragging && 'cursor-grabbing opacity-100')}
        >
          <GripVerticalIcon aria-hidden className="size-4" />
        </button>
      ) : null}
      <Checkbox
        checked={item.done}
        disabled={!editable}
        aria-label={item.done ? m.tasks.uncheckItem({ text: item.text }) : m.tasks.checkItem({ text: item.text })}
        onCheckedChange={(checked) => {
          onEdit?.({ kind: 'toggle-item', itemId: item.id, done: checked === true });
        }}
      />
      <ItemText
        key={item.text}
        item={item}
        editable={editable}
        onRename={(text) => {
          onEdit?.({ kind: 'rename-item', itemId: item.id, text });
        }}
      />
      {editable ? (
        <button
          type="button"
          aria-label={m.tasks.deleteItem({ text: item.text, checklist: checklistTitle })}
          onClick={() => {
            onEdit?.({ kind: 'delete-item', itemId: item.id });
          }}
          className={iconButton}
        >
          <Trash2Icon aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </li>
  );
}

function AddItem({ onAdd }: { onAdd: (text: string) => void }) {
  const [draft, setDraft] = useState('');
  return (
    <form
      className="flex items-center gap-2 border-t border-border pt-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const text = draft.trim();
        if (text === '') return;
        onAdd(text);
        setDraft('');
      }}
    >
      <PlusIcon aria-hidden className="ml-2 size-4 shrink-0 text-muted-foreground" />
      <Input
        aria-label={m.tasks.newItem}
        placeholder={m.tasks.addItemPlaceholder}
        className="h-8 border-transparent bg-transparent shadow-none hover:border-input"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
    </form>
  );
}

function Title({ title, editable, onRename }: { title: string; editable: boolean; onRename: (title: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);

  function commit() {
    const next = draft.trim();
    if (next !== '' && next !== title) onRename(next);
    setEditing(false);
  }

  if (editing) {
    return (
      <Input
        autoFocus
        aria-label={m.tasks.checklistName}
        className="h-7 min-w-0 flex-1 text-sm font-bold"
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }
  return editable ? (
    <h4 className="min-w-0 flex-1 text-sm font-bold text-foreground">
      <button
        type="button"
        title={m.tasks.clickToRename}
        onClick={() => {
          setDraft(title);
          setEditing(true);
        }}
        className={cn('-mx-1.5 max-w-full cursor-text truncate rounded-sm px-1.5 py-0.5 text-left hover:bg-accent/60', focusRing)}
      >
        {title}
      </button>
    </h4>
  ) : (
    <h4 className="min-w-0 flex-1 truncate text-sm font-bold text-foreground">{title}</h4>
  );
}

function Checklist({ checklist, onEdit, className }: ChecklistProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editable = onEdit !== undefined;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );
  const { items } = checklist;
  const closed = items.filter((item) => item.done).length;
  const ids = items.map((item) => item.id);
  const nameOf = (id: UniqueIdentifier) => items.find((item) => item.id === String(id))?.text ?? String(id);
  const positionOf = (id: UniqueIdentifier) => m.tasks.dragPosition({ position: ids.indexOf(String(id)) + 1, total: ids.length });

  const announcements: Announcements = {
    onDragStart: ({ active }) => m.tasks.dragStart({ name: nameOf(active.id), position: positionOf(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? m.tasks.dragOver({ name: nameOf(active.id), position: positionOf(over.id) }) : m.tasks.dragOutside({ name: nameOf(active.id) }),
    onDragEnd: ({ active, over }) =>
      over ? m.tasks.dragDropped({ name: nameOf(active.id), position: positionOf(over.id) }) : m.tasks.dragReturned({ name: nameOf(active.id) }),
    onDragCancel: ({ active }) => m.tasks.dragCancelled({ name: nameOf(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onEdit?.({ kind: 'reorder-items', itemIds: arrayMove(ids, from, to) });
  }

  return (
    <section
      data-slot="checklist"
      aria-label={m.tasks.checklistLabel({ title: checklist.title })}
      className={cn('group/checklist flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3', className)}
    >
      <div className="flex min-h-7 items-center gap-3">
        <Title
          key={checklist.title}
          title={checklist.title}
          editable={editable}
          onRename={(title) => {
            onEdit?.({ kind: 'rename', title });
          }}
        />
        <span
          className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums"
          title={m.tasks.checkedOfItems({ closed, total: items.length })}
        >
          {items.length > 0 ? (
            <>
              <span>
                {closed}/{items.length}
              </span>
              <Progress
                value={closed}
                max={items.length}
                aria-label={m.tasks.checkedOfItems({ closed, total: items.length })}
                className="w-16"
              />
            </>
          ) : (
            m.tasks.noItems
          )}
        </span>
        {editable ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.tasks.deleteChecklist({ title: checklist.title })}
            className="text-muted-foreground"
            onClick={() => {
              if (items.length === 0) onEdit({ kind: 'delete' });
              else setConfirmDelete(true);
            }}
          >
            <Trash2Icon />
          </Button>
        ) : null}
      </div>

      {items.length > 0 ? (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
          accessibility={{
            announcements,
            screenReaderInstructions: {
              draggable: m.tasks.dragInstructions,
            },
          }}
        >
          <SortableContext items={ids} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col border-t border-border">
              {items.map((item) => (
                <Item key={item.id} item={item} checklistTitle={checklist.title} editable={editable} onEdit={onEdit} />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      ) : null}

      {editable ? (
        <AddItem
          onAdd={(text) => {
            onEdit({ kind: 'add-item', text });
          }}
        />
      ) : null}

      {editable ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={m.tasks.deleteChecklistQuestion({ title: checklist.title })}
          description={m.tasks.deleteChecklistDescription({ count: items.length })}
          confirmLabel={m.tasks.deleteChecklistConfirm}
          cancelLabel={m.tasks.keepChecklist}
          onConfirm={() => {
            setConfirmDelete(false);
            onEdit({ kind: 'delete' });
          }}
        />
      ) : null}
    </section>
  );
}

export { Checklist, type ChecklistProps };
