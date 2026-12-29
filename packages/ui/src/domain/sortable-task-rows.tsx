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
import { GripVerticalIcon } from 'lucide-react';

import type { Actor, CustomFieldDef, ListColumnId, Status, TaskPatch, TaskReorder, TaskSummary } from '#lib/domain';
import { focusRing } from '#lib/styles';

import type {} from './dnd-kit-jsx';
import { TaskRow, type RowSelection } from './task-row';

interface RowsProps {
  tasks: TaskSummary[];
  statuses: Status[];
  today: string;
  openTaskRef: string | null;
  onOpen: (ref: string) => void;
  onChange: (task: TaskSummary, patch: TaskPatch) => void;
  showAssignee?: boolean;
  assignees?: Actor[];
  fields?: CustomFieldDef[];
  showTags?: boolean;
  /** Visible columns, in order; without them, the previous order applies. */
  columns?: ListColumnId[];
  /** Batch selection of each row; without this function, the rows have no selection box. */
  selectionOf?: (task: TaskSummary) => RowSelection;
  /** Asks to move the task to the "Trash"; with it, each row gets the "More actions" menu with "Delete". */
  onDeleteTask?: (task: TaskSummary) => void;
}

interface SortableTaskRowsProps extends RowsProps {
  /** Manual ordering: the rows get a handle and can change position within the group. */
  reorderable: boolean;
  /** Row dropped at another position in the group; the data layer checks the revision. */
  onReorder?: (move: TaskReorder) => void;
  /** Name of the group, for the screen reader's announcements. */
  groupName: string;
}

function SortableRow({ task, ...props }: Omit<RowsProps, 'tasks'> & { task: TaskSummary }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
  });
  return (
    <TaskRow
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-dragging={isDragging || undefined}
      task={task}
      statuses={props.statuses}
      today={props.today}
      selected={props.openTaskRef === task.ref}
      onOpen={props.onOpen}
      onChange={(patch) => {
        props.onChange(task, patch);
      }}
      showAssignee={props.showAssignee ?? false}
      assignees={props.assignees ?? []}
      fields={props.fields ?? []}
      showTags={props.showTags ?? false}
      {...(props.columns ? { columns: props.columns } : {})}
      {...(props.selectionOf ? { selection: props.selectionOf(task) } : {})}
      {...(props.onDeleteTask ? { onDelete: () => { props.onDeleteTask?.(task); } } : {})}
      className="data-[dragging]:z-sticky data-[dragging]:rounded-md data-[dragging]:border-transparent data-[dragging]:bg-card data-[dragging]:shadow-lg"
      handle={
        <button
          ref={setActivatorNodeRef}
          type="button"
          data-slot="drag-handle"
          {...attributes}
          {...listeners}
          aria-roledescription={m.lists.dragHandle}
          aria-label={m.lists.moveTaskHandle({ ref: task.ref })}
          className={cn(
            'flex h-7 w-5 cursor-grab items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-fast',
            'group-hover/row:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 data-[dragging]:cursor-grabbing',
            isDragging && 'cursor-grabbing opacity-100',
            focusRing,
          )}
        >
          <GripVerticalIcon aria-hidden className="size-4" />
        </button>
      }
    />
  );
}

function SortableTaskRows({ tasks, reorderable, onReorder, groupName, ...rowProps }: SortableTaskRowsProps) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    }),
  );

  if (!reorderable || !onReorder) {
    return tasks.map((task) => (
      <TaskRow
        key={task.id}
        task={task}
        statuses={rowProps.statuses}
        today={rowProps.today}
        selected={rowProps.openTaskRef === task.ref}
        onOpen={rowProps.onOpen}
        onChange={(patch) => {
          rowProps.onChange(task, patch);
        }}
        showAssignee={rowProps.showAssignee ?? false}
        assignees={rowProps.assignees ?? []}
        fields={rowProps.fields ?? []}
        showTags={rowProps.showTags ?? false}
        {...(rowProps.columns ? { columns: rowProps.columns } : {})}
        {...(rowProps.selectionOf ? { selection: rowProps.selectionOf(task) } : {})}
        {...(rowProps.onDeleteTask ? { onDelete: () => { rowProps.onDeleteTask?.(task); } } : {})}
      />
    ));
  }

  const ids = tasks.map((task) => task.id);
  const nameOf = (id: UniqueIdentifier) => {
    const task = tasks.find((item) => item.id === String(id));
    return task ? `${task.ref}, ${task.title}` : String(id);
  };
  const positionOf = (id: UniqueIdentifier) =>
    m.lists.optionPosition({ position: String(ids.indexOf(String(id)) + 1), total: String(ids.length) });

  const announcements: Announcements = {
    onDragStart: ({ active }) => m.lists.pickedRow({ name: nameOf(active.id), position: positionOf(active.id), group: groupName }),
    onDragOver: ({ active, over }) =>
      over ? m.lists.isAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.outOfGroup({ name: nameOf(active.id) }),
    onDragEnd: ({ active, over }) =>
      over ? m.lists.droppedAt({ name: nameOf(active.id), position: positionOf(over.id) }) : m.lists.backInPlace({ name: nameOf(active.id) }),
    onDragCancel: ({ active }) => m.lists.rowDragCanceled({ name: nameOf(active.id) }),
  };

  function handleDragEnd({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id || !onReorder) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    const next = arrayMove(ids, from, to);
    const task = tasks[from];
    if (!task) return;
    onReorder({ taskId: task.id, ref: task.ref, beforeId: next[to - 1] ?? null, afterId: next[to + 1] ?? null });
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragEnd={handleDragEnd}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: m.lists.rowSortInstructions,
        },
      }}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {tasks.map((task) => (
          <SortableRow key={task.id} task={task} {...rowProps} />
        ))}
      </SortableContext>
    </DndContext>
  );
}

export { SortableTaskRows, type SortableTaskRowsProps };
