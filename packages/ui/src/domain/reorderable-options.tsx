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
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from 'cn';
import { GripVerticalIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';

import { Checkbox } from '#components/checkbox';
import { focusRing } from '#lib/styles';

import type {} from './dnd-kit-jsx';

interface ReorderableOption {
  id: string;
  label: string;
  icon?: ReactNode;
}

interface ReorderableOptionsProps {
  /** All the options that exist, in the order they appear under "Hidden". */
  options: ReorderableOption[];
  /** Ids of the visible options, in the order they appear. */
  value: string[];
  onChange: (value: string[]) => void;
  /** Name of what is sorted, for the screen reader's announcements: "column", "field". */
  noun: string;
  /** Group text for the visible and the hidden ones. */
  visibleLabel?: string;
  hiddenLabel?: string;
}

function VisibleRow({ option, noun, onHide }: { option: ReorderableOption; noun: string; onHide: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: option.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      className="flex h-8 items-center gap-1.5 rounded-md pr-1 data-[dragging]:z-sticky data-[dragging]:bg-card data-[dragging]:shadow-md"
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        aria-roledescription={m.lists.dragHandle}
        aria-label={m.lists.moveOption({ noun, name: option.label })}
        className={cn(
          'flex size-6 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground',
          isDragging && 'cursor-grabbing',
          focusRing,
        )}
      >
        <GripVerticalIcon aria-hidden className="size-4" />
      </button>
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          checked
          onCheckedChange={() => {
            onHide();
          }}
        />
        {option.icon}
        <span className="truncate">{option.label}</span>
      </label>
    </li>
  );
}

function ReorderableOptions({ options, value, onChange, noun, visibleLabel = m.lists.visible, hiddenLabel = m.lists.hidden }: ReorderableOptionsProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );
  const visibleId = useId();
  const hiddenId = useId();
  const visible = value.flatMap((id) => options.filter((option) => option.id === id));
  const hidden = options.filter((option) => !value.includes(option.id));
  const nameOf = (id: string | number) => options.find((option) => option.id === String(id))?.label ?? String(id);
  const positionOf = (id: string | number) =>
    m.lists.optionPosition({ position: String(value.indexOf(String(id)) + 1), total: String(value.length) });

  const announcements: Announcements = {
    onDragStart: ({ active }) => m.lists.pickedOption({ noun, name: nameOf(active.id), position: positionOf(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? m.lists.isAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.outOfList({ name: nameOf(active.id) }),
    onDragEnd: ({ active, over }) =>
      over ? m.lists.droppedAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.backInPlace({ name: nameOf(active.id) }),
    onDragCancel: ({ active }) => m.lists.dragCanceled({ name: nameOf(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const from = value.indexOf(String(active.id));
    const to = value.indexOf(String(over.id));
    if (from >= 0 && to >= 0) onChange(arrayMove(value, from, to));
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-labelledby={visibleId} className="flex flex-col gap-1">
        <p id={visibleId} className="pb-1 text-xs font-semibold text-muted-foreground">
          {visibleLabel}
        </p>
        {visible.length === 0 ? <p className="px-1 text-sm text-muted-foreground">{m.lists.noneVisible}</p> : null}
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
          <SortableContext items={visible.map((option) => option.id)} strategy={verticalListSortingStrategy}>
            <ul className="flex flex-col">
              {visible.map((option) => (
                <VisibleRow
                  key={option.id}
                  option={option}
                  noun={noun}
                  onHide={() => {
                    onChange(value.filter((id) => id !== option.id));
                  }}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </div>
      {hidden.length > 0 ? (
        <div role="group" aria-labelledby={hiddenId} className="flex flex-col gap-1 border-t border-border pt-3">
          <p id={hiddenId} className="pb-1 text-xs font-semibold text-muted-foreground">
            {hiddenLabel}
          </p>
          <ul className="flex flex-col">
            {hidden.map((option) => (
              <li key={option.id} className="flex h-8 items-center pl-7">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
                  <Checkbox
                    checked={false}
                    onCheckedChange={() => {
                      onChange([...value, option.id]);
                    }}
                  />
                  {option.icon}
                  <span className="truncate">{option.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export { ReorderableOptions, type ReorderableOption, type ReorderableOptionsProps };
