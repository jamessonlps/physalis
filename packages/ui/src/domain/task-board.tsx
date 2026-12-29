import { m } from '@physalis/i18n';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  closestCorners,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type KeyboardCoordinateGetter,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { cn } from 'cn';
import { GripVerticalIcon } from 'lucide-react';
import { useId, useMemo, useState, type KeyboardEvent } from 'react';

import type { BucketMark, BucketMove, CustomFieldDef, Status, TaskBucket, TaskGroup, TaskMove, TaskSummary } from '#lib/domain';
import { focusRing } from '#lib/styles';
import { statusPlaceAt, statusStepPlace, statusesOfGroup, type ListStatusItem, type StatusEditorOptions } from '#lib/statuses';

import { BoardCard } from './board-card';
import { AddStatusColumn, BoardColumn } from './board-column';
import { DeleteStatusDialog } from './delete-status-dialog';
import { DeleteTaskDialog, type DeletingTask } from './delete-task-dialog';
import type {} from './dnd-kit-jsx';

type Columns = Record<string, string[]>;

const COLUMN_PREFIX = 'column:';
const COLUMN_SORT_PREFIX = 'status-column:';

interface CardProps {
  task: TaskSummary;
  today: string;
  fields: CustomFieldDef[];
  selected: boolean;
  onOpen: (ref: string) => void;
  onDelete?: ((task: TaskSummary) => void) | undefined;
}

function openOnEnter(isDragging: boolean, task: TaskSummary, onOpen: (ref: string) => void) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' && !isDragging && event.target === event.currentTarget) {
      event.preventDefault();
      event.stopPropagation();
      onOpen(task.ref);
    }
  };
}

function SortableCard({ task, today, fields, selected, onOpen, onDelete }: CardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <BoardCard
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      aria-roledescription={m.lists.draggableCard}
      task={task}
      today={today}
      fields={fields}
      selected={selected}
      state={isDragging ? 'placeholder' : 'idle'}
      onOpen={onOpen}
      {...(onDelete ? { onDelete: () => { onDelete(task); } } : {})}
      onKeyDownCapture={openOnEnter(isDragging, task, onOpen)}
    />
  );
}

function DraggableCard({ task, today, fields, selected, onOpen, onDelete }: CardProps) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: task.id });
  return (
    <BoardCard
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      aria-roledescription={m.lists.draggableCard}
      task={task}
      today={today}
      fields={fields}
      selected={selected}
      state={isDragging ? 'placeholder' : 'idle'}
      onOpen={onOpen}
      {...(onDelete ? { onDelete: () => { onDelete(task); } } : {})}
      onKeyDownCapture={openOnEnter(isDragging, task, onOpen)}
    />
  );
}

interface ColumnData {
  id: string;
  status?: Status;
  bucket?: { key: string; label: string; mark: BucketMark };
  tasks: TaskSummary[];
}

function DroppableColumn({
  column,
  taskIds,
  tasks,
  reorderable,
  today,
  fields,
  openTaskRef,
  activeId,
  overColumn,
  onOpen,
  onDeleteTask,
  onAddTask,
  statusEditor,
  onDeleteStatus,
}: {
  column: ColumnData;
  taskIds: string[];
  tasks: Map<string, TaskSummary>;
  reorderable: boolean;
  today: string;
  fields: CustomFieldDef[];
  openTaskRef: string | null;
  activeId: string | null;
  overColumn: string | null;
  onOpen: (ref: string) => void;
  onDeleteTask?: ((task: TaskSummary) => void) | undefined;
  onAddTask?: ((title: string) => void) | undefined;
  statusEditor?: StatusEditorOptions | undefined;
  onDeleteStatus?: ((status: ListStatusItem) => void) | undefined;
}) {
  const { setNodeRef } = useDroppable({ id: `${COLUMN_PREFIX}${column.id}` });
  const item = statusEditor?.statuses.find((candidate) => candidate.id === column.id);
  const editable = statusEditor !== undefined && item !== undefined && column.status !== undefined;
  const { attributes, listeners, setNodeRef: setColumnRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: `${COLUMN_SORT_PREFIX}${column.id}`,
    disabled: { draggable: !editable || statusEditor.busy === true, droppable: !editable || statusEditor.busy === true || activeId !== null },
  });
  const instructionsId = useId();
  const cards = taskIds.flatMap((id) => {
    const task = tasks.get(id);
    return task ? [task] : [];
  });
  const Card = reorderable ? SortableCard : DraggableCard;
  const content = cards.map((task) => (
    <Card key={task.id} task={task} today={today} fields={fields} selected={openTaskRef === task.ref} onOpen={onOpen} onDelete={onDeleteTask} />
  ));
  const status = column.status && item ? { ...column.status, color: column.status.color ?? item.color } : column.status;
  const name = column.status?.name ?? '';
  const editing =
    editable
      ? {
          item,
          statuses: statusEditor.statuses,
          busy: statusEditor.busy ?? false,
          canMoveLeft: statusStepPlace(statusEditor.statuses, item.id, -1) !== null,
          canMoveRight: statusStepPlace(statusEditor.statuses, item.id, 1) !== null,
          onUpdate: (changes: Parameters<StatusEditorOptions['onUpdate']>[1]) => {
            statusEditor.onUpdate(item.id, changes);
          },
          onMove: (step: -1 | 1) => {
            const place = statusStepPlace(statusEditor.statuses, item.id, step);
            if (place) statusEditor.onReorder(item.id, place);
          },
          onDelete: () => {
            onDeleteStatus?.(item);
          },
          dragHandle: (
            <>
              <button
                ref={setActivatorNodeRef}
                type="button"
                {...attributes}
                {...listeners}
                disabled={statusEditor.busy === true}
                aria-describedby={instructionsId}
                aria-roledescription={m.lists.dragHandle}
                aria-label={m.lists.moveColumn({ name })}
                className={cn(
                  '-ml-1 flex size-5 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground',
                  isDragging && 'cursor-grabbing',
                  focusRing,
                )}
              >
                <GripVerticalIcon aria-hidden className="size-4" />
              </button>
              <span id={instructionsId} hidden>
                {m.lists.columnSortInstructions}
              </span>
            </>
          ),
        }
      : undefined;
  return (
    <BoardColumn
      {...(status ? { status } : {})}
      {...(column.bucket ? { bucket: column.bucket } : {})}
      count={cards.length}
      bodyRef={setNodeRef}
      isDragging={activeId !== null}
      isDropTarget={activeId !== null && overColumn === column.id}
      {...(onAddTask ? { onAddTask } : {})}
      {...(editing ? { editing } : {})}
      {...(editable
        ? {
            ref: setColumnRef,
            style: { transform: CSS.Translate.toString(transform), transition },
            className: cn(isDragging && 'z-sticky opacity-90 shadow-lg'),
          }
        : {})}
    >
      {reorderable ? (
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {content}
        </SortableContext>
      ) : (
        content
      )}
    </BoardColumn>
  );
}

interface TaskBoardProps {
  /** Columns by status. When `buckets` comes, the columns are its groups. */
  groups: TaskGroup[];
  /** Columns of a board grouped by another field: priority, type, assignee, tag or dropdown. */
  buckets?: TaskBucket[];
  /** Card dropped into another column of a board with `buckets`. */
  onMoveToBucket?: (move: BucketMove) => void;
  /** Creates a task already in the column's group, on a board with `buckets`. */
  onCreateInBucket?: (bucketKey: string, title: string) => void;
  /**
   * Manual ordering: dragging also reorders within the column. Ordered by
   * due date or priority, dragging only changes the status.
   */
  reorderable: boolean;
  today: string;
  /** Custom fields shown on the card, in order. */
  cardFields?: CustomFieldDef[];
  openTaskRef?: string | null;
  /** Columns with loading cards. */
  loading?: boolean;
  onOpenTask: (ref: string) => void;
  /** Moves the task to the "Trash", after the confirmation dialog the board opens. Without it, the cards have no "Delete" menu. */
  onDeleteTask?: (taskId: string) => void;
  /** Card dropped into another column or another position. */
  onMoveTask: (move: TaskMove) => void;
  /** Creates a task already with the column's status. */
  onCreateTask?: (statusId: string, title: string) => void;
  /**
   * Status editing: each column gets the menu (rename, color, group, position, delete) and the handle to
   * reorder within the group, and the board ends in the "Add status" column. It only applies by status: with
   * `buckets`, it is ignored.
   */
  statusEditor?: StatusEditorOptions;
}

function TaskBoard({
  groups,
  buckets,
  onMoveToBucket,
  onCreateInBucket,
  reorderable,
  today,
  cardFields = [],
  openTaskRef = null,
  loading = false,
  onOpenTask,
  onDeleteTask,
  onMoveTask,
  onCreateTask,
  statusEditor,
}: TaskBoardProps) {
  const editor = buckets ? undefined : statusEditor;
  const [deletingTask, setDeletingTask] = useState<DeletingTask | null>(null);
  const [deleting, setDeleting] = useState<ListStatusItem | null>(null);
  const columnList = useMemo<ColumnData[]>(
    () =>
      buckets
        ? buckets.map((bucket) => ({ id: bucket.key, bucket: { key: bucket.key, label: bucket.label, mark: bucket.mark }, tasks: bucket.tasks }))
        : groups.map((group) => ({ id: group.status.id, status: group.status, tasks: group.tasks })),
    [buckets, groups],
  );
  const coordinateGetter: KeyboardCoordinateGetter = (event, args) => {
    const activeKey = String(args.context.active?.id ?? '');
    if (!activeKey.startsWith(COLUMN_SORT_PREFIX)) return sortableKeyboardCoordinates(event, args);
    event.preventDefault();
    const { collisionRect, droppableRects, droppableContainers } = args.context;
    if (!collisionRect || (event.code !== 'ArrowLeft' && event.code !== 'ArrowRight')) return undefined;
    const groupOf = (key: string) => columnList.find((column) => column.id === key.slice(COLUMN_SORT_PREFIX.length))?.status?.group;
    const group = groupOf(activeKey);
    const goingLeft = event.code === 'ArrowLeft';
    let best: { left: number; top: number } | undefined;
    for (const container of droppableContainers.getEnabled()) {
      const key = String(container.id);
      const rect = droppableRects.get(container.id);
      if (!rect || key === activeKey || !key.startsWith(COLUMN_SORT_PREFIX) || groupOf(key) !== group) continue;
      const beyond = goingLeft ? rect.left < collisionRect.left : rect.left > collisionRect.left;
      if (beyond && (!best || Math.abs(rect.left - collisionRect.left) < Math.abs(best.left - collisionRect.left))) best = rect;
    }
    return best ? { x: best.left, y: best.top } : undefined;
  };
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter, keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] } }),
  );

  const tasks = useMemo(() => new Map(columnList.flatMap((column) => column.tasks.map((task) => [task.id, task]))), [columnList]);
  const baseColumns = useMemo<Columns>(
    () => Object.fromEntries(columnList.map((column) => [column.id, column.tasks.map((task) => task.id)])),
    [columnList],
  );
  const [drag, setDrag] = useState<{ activeId: string; columns: Columns; overColumn: string | null } | null>(null);
  const columns = drag?.columns ?? baseColumns;

  function columnOf(id: UniqueIdentifier, source: Columns): string | null {
    const key = String(id);
    if (key.startsWith(COLUMN_PREFIX)) return key.slice(COLUMN_PREFIX.length);
    return Object.keys(source).find((statusId) => source[statusId]?.includes(key)) ?? null;
  }

  function nameOf(id: UniqueIdentifier): string {
    const key = String(id);
    if (key.startsWith(COLUMN_SORT_PREFIX)) {
      const column = columnList.find((item) => item.id === key.slice(COLUMN_SORT_PREFIX.length));
      return m.lists.columnRef({ name: column?.status?.name ?? key });
    }
    if (key.startsWith(COLUMN_PREFIX)) {
      const statusId = key.slice(COLUMN_PREFIX.length);
      const column = columnList.find((item) => item.id === statusId);
      return m.lists.columnRef({ name: column?.bucket?.label ?? column?.status?.name ?? statusId });
    }
    const task = tasks.get(key);
    return task ? `${task.ref}, ${task.title}` : key;
  }

  const announcements: Announcements = {
    onDragStart: ({ active }) => m.lists.picked({ name: nameOf(active.id) }),
    onDragOver: ({ active, over }) =>
      over ? m.lists.isOver({ name: nameOf(active.id), target: nameOf(over.id) }) : m.lists.outOfColumns({ name: nameOf(active.id) }),
    onDragEnd: ({ active, over }) =>
      over ? m.lists.droppedOver({ name: nameOf(active.id), target: nameOf(over.id) }) : m.lists.droppedOutOfColumns({ name: nameOf(active.id) }),
    onDragCancel: ({ active }) => m.lists.dragCanceled({ name: nameOf(active.id) }),
  };

  const collisionDetection: CollisionDetection = (args) => {
    const activeKey = String(args.active.id);
    if (!activeKey.startsWith(COLUMN_SORT_PREFIX)) {
      return closestCorners({
        ...args,
        droppableContainers: args.droppableContainers.filter((container) => !String(container.id).startsWith(COLUMN_SORT_PREFIX)),
      });
    }
    const groupOf = (key: string) => columnList.find((column) => column.id === key.slice(COLUMN_SORT_PREFIX.length))?.status?.group;
    const group = groupOf(activeKey);
    return closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter(
        (container) => String(container.id).startsWith(COLUMN_SORT_PREFIX) && groupOf(String(container.id)) === group,
      ),
    });
  };

  function handleColumnDragEnd({ active, over }: DragEndEvent) {
    if (!over || !editor) return;
    const id = String(active.id).slice(COLUMN_SORT_PREFIX.length);
    const overId = String(over.id).slice(COLUMN_SORT_PREFIX.length);
    const group = editor.statuses.find((status) => status.id === id)?.group;
    if (!group) return;
    const ids = statusesOfGroup(editor.statuses, group).map((status) => status.id);
    const place = statusPlaceAt(ids, id, ids.indexOf(overId));
    if (place) editor.onReorder(id, place);
  }

  function handleDragStart({ active }: DragStartEvent) {
    if (String(active.id).startsWith(COLUMN_SORT_PREFIX)) return;
    setDrag({ activeId: String(active.id), columns: baseColumns, overColumn: columnOf(active.id, baseColumns) });
  }

  function handleDragOver({ active, over }: DragOverEvent) {
    if (!drag || !over || String(active.id).startsWith(COLUMN_SORT_PREFIX)) return;
    const from = columnOf(active.id, drag.columns);
    const to = columnOf(over.id, drag.columns);
    if (!from || !to) return;
    if (from === to) {
      if (drag.overColumn !== to) setDrag({ ...drag, overColumn: to });
      return;
    }
    const source = (drag.columns[from] ?? []).filter((id) => id !== drag.activeId);
    const target = [...(drag.columns[to] ?? [])];
    const overIndex = target.indexOf(String(over.id));
    target.splice(reorderable && overIndex >= 0 ? overIndex : target.length, 0, drag.activeId);
    setDrag({ ...drag, overColumn: to, columns: { ...drag.columns, [from]: source, [to]: target } });
  }

  function handleDragEnd(event: DragEndEvent) {
    if (String(event.active.id).startsWith(COLUMN_SORT_PREFIX)) {
      handleColumnDragEnd(event);
      return;
    }
    const { over } = event;
    const current = drag;
    setDrag(null);
    if (!current || !over) return;
    const task = tasks.get(current.activeId);
    const to = columnOf(over.id, current.columns);
    if (!task || !to) return;

    let finalColumn = current.columns[to] ?? [];
    if (reorderable) {
      const from = finalColumn.indexOf(current.activeId);
      const overIndex = finalColumn.indexOf(String(over.id));
      if (from >= 0 && overIndex >= 0 && from !== overIndex) finalColumn = arrayMove(finalColumn, from, overIndex);
    }

    const from = columnOf(current.activeId, baseColumns) ?? to;
    const columnChanged = from !== to;
    const index = finalColumn.indexOf(current.activeId);
    const originalIndex = (baseColumns[to] ?? []).indexOf(current.activeId);
    const orderChanged = reorderable && index !== originalIndex;
    if (!columnChanged && !orderChanged) return;

    if (buckets) {
      onMoveToBucket?.({
        taskId: task.id,
        ref: task.ref,
        fromKey: from,
        toKey: to,
        beforeId: reorderable ? (finalColumn[index - 1] ?? null) : null,
        afterId: reorderable ? (finalColumn[index + 1] ?? null) : null,
      });
      return;
    }

    onMoveTask({
      taskId: task.id,
      ref: task.ref,
      toStatusId: to,
      beforeId: reorderable ? (finalColumn[index - 1] ?? null) : null,
      afterId: reorderable ? (finalColumn[index + 1] ?? null) : null,
    });
  }

  const activeTask = drag ? tasks.get(drag.activeId) : undefined;

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={collisionDetection}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={() => {
        setDrag(null);
      }}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            m.lists.boardInstructions,
        },
      }}
    >
      <div
        data-slot="task-board"
        aria-busy={loading || undefined}
        className="flex min-h-0 flex-1 gap-3 overflow-x-auto px-4 pt-3 pb-6 sm:px-6"
      >
        <SortableContext
          items={editor ? columnList.map((column) => `${COLUMN_SORT_PREFIX}${column.id}`) : []}
          strategy={horizontalListSortingStrategy}
        >
        {loading
          ? columnList.map((column) => (
              <BoardColumn
                key={column.id}
                {...(column.status ? { status: column.status } : {})}
                {...(column.bucket ? { bucket: column.bucket } : {})}
                count={0}
                loading
              />
            ))
          : columnList.map((column) => (
              <DroppableColumn
                key={column.id}
                column={column}
                taskIds={columns[column.id] ?? []}
                tasks={tasks}
                reorderable={reorderable}
                today={today}
                fields={cardFields}
                openTaskRef={openTaskRef}
                activeId={drag?.activeId ?? null}
                overColumn={drag?.overColumn ?? null}
                onOpen={onOpenTask}
                onDeleteTask={
                  onDeleteTask
                    ? (task) => {
                        setDeletingTask({ id: task.id, ref: task.ref, subtaskCount: task.subtasks.total });
                      }
                    : undefined
                }
                onAddTask={
                  buckets
                    ? onCreateInBucket
                      ? (title) => {
                          onCreateInBucket(column.id, title);
                        }
                      : undefined
                    : onCreateTask
                      ? (title) => {
                          onCreateTask(column.id, title);
                        }
                      : undefined
                }
                statusEditor={editor}
                onDeleteStatus={setDeleting}
              />
            ))}
        {editor && !loading ? (
          <AddStatusColumn
            statuses={editor.statuses}
            busy={editor.busy ?? false}
            onCreate={(input) => {
              editor.onCreate(input);
            }}
          />
        ) : null}
        </SortableContext>
      </div>
      <DragOverlay>
        {activeTask ? <BoardCard task={activeTask} today={today} fields={cardFields} state="overlay" onOpen={() => undefined} /> : null}
      </DragOverlay>
      {onDeleteTask ? (
        <DeleteTaskDialog
          task={deletingTask}
          onOpenChange={(next) => {
            if (!next) setDeletingTask(null);
          }}
          onConfirm={(taskId) => {
            onDeleteTask(taskId);
            setDeletingTask(null);
          }}
        />
      ) : null}
      {editor ? (
        <DeleteStatusDialog
          status={deleting}
          statuses={editor.statuses}
          busy={editor.busy ?? false}
          onOpenChange={(next) => {
            if (!next) setDeleting(null);
          }}
          onConfirm={(target) => {
            if (deleting) editor.onDelete(deleting.id, target);
            setDeleting(null);
          }}
        />
      ) : null}
    </DndContext>
  );
}

export { TaskBoard, type TaskBoardProps };
