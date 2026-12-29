import {
  PRIORITY_LABEL,
  formatDate,
  type Actor,
  type PlanOperation,
  type PlanState,
  type Status,
  type Tag,
  type TaskPatch,
} from '@physalis/ui';

import type { ListRecord, PlanPayload, PlanRecord, TaskRecord } from '../engine/types';

interface PlanContext {
  tasks: Record<string, TaskRecord>;
  lists: ListRecord[];
  tags: Tag[];
  actors: Record<string, Actor>;
  locationOf: (listId: string) => string;
  now: Date;
}

const MINUTE = 60_000;

function at(now: Date, minutesFromNow: number): string {
  return new Date(now.getTime() + minutesFromNow * MINUTE).toISOString();
}

function hash(seed: string): string {
  const pool = '7c1e9b04d2a65f38e0c4b9a17d3f52e8a60b4f91c3d27e58b0a69f14c8e2d735';
  const start = seed.length % 8;
  return `sha256:${pool.slice(start)}${pool.slice(0, start)}`.slice(0, 7 + 40);
}

function statusName(list: ListRecord | undefined, statusId: string): string {
  return list?.statuses.find((status) => status.id === statusId)?.name ?? 'No status';
}

function defaultTarget(source: Status, destination: ListRecord): Status | undefined {
  return destination.statuses.find((status) => status.group === source.group);
}

export function createPlans(context: PlanContext): PlanRecord[] {
  const { now } = context;
  const taskOf = (n: number): TaskRecord => {
    const task = context.tasks[`t-${String(n)}`];
    if (!task) throw new Error(`Task ${String(n)} absent from the seed`);
    return task;
  };
  const listOf = (id: string): ListRecord | undefined => context.lists.find((list) => list.id === id);
  const agent = (id: string): Actor => context.actors[id] ?? { id, name: id, kind: 'agent' };

  const moveOp = (id: string, n: number, toListId: string): [PlanOperation, PlanPayload] => {
    const task = taskOf(n);
    const from = listOf(task.listId);
    const to = listOf(toListId);
    const source = from?.statuses.find((status) => status.id === task.statusId);
    const target = source && to ? defaultTarget(source, to) : undefined;
    const statusMap: Record<string, string> = {};
    for (const item of Object.values(context.tasks)) {
      if (item.id !== task.id && item.parentId !== task.id) continue;
      const from = listOf(item.listId)?.statuses.find((status) => status.id === item.statusId);
      const mapped = from && to ? defaultTarget(from, to) : undefined;
      if (from && mapped) statusMap[from.id] = mapped.id;
    }
    const changes = [{ field: 'List', before: context.locationOf(task.listId), after: context.locationOf(toListId) }];
    if (source && target && source.name !== target.name) changes.push({ field: 'Status', before: source.name, after: target.name });
    return [
      { id, kind: 'move', ref: task.ref, title: task.title, expectedRevision: task.revision, changes, conflict: null },
      { kind: 'move', taskId: task.id, toListId, statusMap },
    ];
  };

  const archiveOp = (id: string, n: number): [PlanOperation, PlanPayload] => {
    const task = taskOf(n);
    return [
      { id, kind: 'archive', ref: task.ref, title: task.title, expectedRevision: task.revision, changes: [], conflict: null },
      { kind: 'archive', taskId: task.id },
    ];
  };

  const updateOp = (id: string, n: number, patch: TaskPatch, changes: { field: string; before: string | null; after: string | null }[]): [PlanOperation, PlanPayload] => {
    const task = taskOf(n);
    return [
      { id, kind: 'update', ref: task.ref, title: task.title, expectedRevision: task.revision, changes, conflict: null },
      { kind: 'update', taskId: task.id, patch },
    ];
  };

  const tagName = (id: string) => context.tags.find((tag) => tag.id === id)?.name ?? id;

  function record(
    id: string,
    title: string,
    kind: PlanRecord['plan']['kind'],
    session: string,
    agentId: string,
    createdMinutesAgo: number,
    validMinutes: number,
    parts: [PlanOperation, PlanPayload][],
    state: PlanState = 'pending',
    outcome: string | null = null,
  ): PlanRecord {
    const decided = state === 'pending' || state === 'expired' ? null : at(now, -createdMinutesAgo + 7);
    return {
      plan: {
        id,
        title,
        kind,
        session,
        agent: agent(agentId),
        createdAt: at(now, -createdMinutesAgo),
        expiresAt: at(now, -createdMinutesAgo + validMinutes),
        state,
        operations: parts.map(([operation]) => operation),
        hash: hash(id),
        decidedBy: decided ? (context.actors['a-you'] ?? null) : null,
        decidedAt: decided,
        outcome,
      },
      payloads: Object.fromEntries(parts.map(([operation, payload]) => [operation.id, payload])),
    };
  }

  const t103 = taskOf(103);
  const t105 = taskOf(105);
  const t114 = taskOf(114);
  const t104 = taskOf(104);
  const t127 = context.tasks['t-127'];

  return [
    record('plan-move-research', 'Move the search and import tasks from Backend to Brain and search', 'move', 'Reorganize the backlog', 'a-claude', 25, 60, [
      moveOp('op-1', 112, 'brain'),
      moveOp('op-2', 106, 'brain'),
      moveOp('op-3', 108, 'brain'),
    ]),
    record('plan-priorities', 'Raise the priority of what is due this week', 'bulk-update', 'Weekly review', 'a-codex', 50, 75, [
      updateOp('op-1', 103, { priority: 'urgent', tagIds: [...t103.tagIds, 'tag-blocker'] }, [
        { field: 'Priority', before: PRIORITY_LABEL[t103.priority], after: PRIORITY_LABEL.urgent },
        { field: 'Tags', before: t103.tagIds.map(tagName).join(', ') || 'empty', after: [...t103.tagIds, 'tag-blocker'].map(tagName).join(', ') },
      ]),
      updateOp('op-2', 105, { priority: 'urgent' }, [{ field: 'Priority', before: PRIORITY_LABEL[t105.priority], after: PRIORITY_LABEL.urgent }]),
      updateOp('op-3', 114, { priority: 'normal', dueDate: t114.dueDate ?? formatIso(now, 7) }, [
        { field: 'Priority', before: PRIORITY_LABEL[t114.priority], after: PRIORITY_LABEL.normal },
        { field: 'Due date', before: t114.dueDate ? formatDate(t114.dueDate) : 'empty', after: formatDate(t114.dueDate ?? formatIso(now, 7)) },
      ]),
    ]),
    record('plan-cleanup', 'Archive the completed tasks in Backend', 'archive', 'Backlog cleanup', 'a-claude', 130, 480, [
      archiveOp('op-1', 101),
      archiveOp('op-2', 102),
      archiveOp('op-3', 113),
    ]),
    record(
      'plan-quota',
      'Replan the quota: block TASK-104 and bring the test forward',
      'bulk-update',
      'Weekly review',
      'a-codex',
      20,
      90,
      [
        updateOp('op-1', 104, { statusId: `${t104.listId}:in-progress`, priority: 'urgent' }, [
          { field: 'Status', before: statusName(listOf(t104.listId), t104.statusId), after: 'In progress' },
        ]),
        ...(t127
          ? [
              updateOp('op-2', 127, { dueDate: formatIso(now, 1) }, [
                { field: 'Due date', before: t127.dueDate ? formatDate(t127.dueDate) : 'empty', after: formatDate(formatIso(now, 1)) },
              ]),
            ]
          : []),
      ],
    ),
    record(
      'plan-blocked',
      'Mark the tasks that depend on Postgres as blocked',
      'bulk-update',
      'Weekly review',
      'a-codex',
      26 * 60,
      60,
      [
        updateOp('op-1', 115, { tagIds: ['tag-infra', 'tag-blocker'] }, [{ field: 'Tags', before: 'infra', after: 'infra, blocked' }]),
        updateOp('op-2', 106, { tagIds: ['tag-backend', 'tag-blocker'] }, [{ field: 'Tags', before: 'backend', after: 'backend, blocked' }]),
      ],
      'applied',
      '2 operations applied to 2 tasks.',
    ),
    record(
      'plan-ideas',
      'Archive all the tasks in Loose ideas',
      'archive',
      'Backlog cleanup',
      'a-claude',
      3 * 24 * 60,
      60,
      [archiveOp('op-1', 136), archiveOp('op-2', 137)],
      'rejected',
    ),
    record('plan-old-research', 'Move the research items to Brain and search', 'move', 'Reorganize the backlog', 'a-claude', 5 * 60, 60, [
      moveOp('op-1', 112, 'brain'),
    ]),
    record(
      'plan-readings',
      'Move the queued readings to the list Routine',
      'move',
      'Reorganize the backlog',
      'a-claude',
      2 * 24 * 60,
      60,
      [moveOp('op-1', 147, 'routine'), moveOp('op-2', 146, 'routine')],
      'failed',
      "The list Routine didn't respond when moving TASK-146. Nothing was changed: the 2 tasks are still in Readings. Try again; if it keeps happening, ask for a new plan.",
    ),
  ];
}

function formatIso(now: Date, days: number): string {
  const date = new Date(now.getTime() + days * 24 * 60 * MINUTE);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
