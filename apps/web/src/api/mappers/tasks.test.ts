import { it, expect, describe } from 'vitest';
import { TaskSummary as ApiTaskSummary, TaskOutput, ListTaskActivityOutput, Tag as ApiTag, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { toTaskSummary, toTaskView, toActivityEntries, revisionConflictOf, type TaskContext } from './tasks';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const DONE = '00000000-0000-4000-8000-0000000000d3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';
const ANA = '00000000-0000-4000-8000-0000000000f3';
const GONE = '00000000-0000-4000-8000-0000000000f9';
const TASK = '00000000-0000-4000-8000-000000000101';
const PARENT = '00000000-0000-4000-8000-000000000102';
const SUB_OPEN = '00000000-0000-4000-8000-000000000103';
const SUB_DONE = '00000000-0000-4000-8000-000000000104';
const TAG_A = '00000000-0000-4000-8000-000000000a01';
const TAG_B = '00000000-0000-4000-8000-000000000a02';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [],
      lists: [
        {
          id: LIST,
          name: 'Home',
          openCount: 2,
          statuses: [
            { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
            { id: DOING, name: 'Doing', color: 'blue', group: 'active', isDefault: true },
            { id: DONE, name: 'Done', color: 'green', group: 'closed', isDefault: true },
          ],
          docs: [],
        },
      ],
      docs: [],
    },
  ],
});

const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;

const CONTEXT: TaskContext = { index: hierarchyIndex(HIERARCHY), actors: actorDirectory(ACTORS, ME) };

function summary(overrides: Record<string, unknown> = {}) {
  return ApiTaskSummary.parse({
    id: SUB_OPEN,
    ref: 'TASK-12',
    title: 'Replace the shower',
    listId: LIST,
    parentTaskId: null,
    statusId: DOING,
    statusGroup: 'active',
    priority: null,
    taskType: 'bug',
    startDate: '2026-10-27',
    dueDate: '2026-11-09',
    assigneeActorId: ME,
    estimateMinutes: 90,
    position: 'a0',
    revision: 4,
    updatedByActorId: CODEX,
    updatedAt: '2026-11-08T13:00:00.000Z',
    subtasks: { total: 2, closed: 1 },
    tags: [],
    checklist: { total: 0, closed: 0 },
    fields: {},
    blockedBy: 0,
    blocking: 0,
    ...overrides,
  });
}

function task(overrides: Record<string, unknown> = {}) {
  return TaskOutput.parse({
    id: TASK,
    workspaceId: WS,
    ref: 'TASK-7',
    title: 'Paint the living room',
    descriptionMd: 'Buy **paint**.',
    listId: LIST,
    parentTaskId: PARENT,
    statusId: TODO,
    taskType: 'task',
    priority: 'high',
    startDate: null,
    dueDate: '2026-12-01',
    assigneeActorId: CODEX,
    estimateMinutes: null,
    position: 'a1',
    revision: 5,
    authorActorId: ANA,
    updatedByActorId: CODEX,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-08T14:00:00.000Z',
    archivedAt: null,
    ...overrides,
  });
}

function activity(items: unknown[]) {
  return ListTaskActivityOutput.parse({ items, nextCursor: null }).items;
}

function entry(
  id: string,
  operation: string,
  revision: number | null,
  actor: (typeof ACTORS)[number],
  at: string,
  changes: unknown[],
  session: { id: string; name: string } | null = null,
) {
  return { id, operation, revision, createdAt: at, actor, session, changes, detail: null };
}

const A1 = '00000000-0000-4000-8000-000000000201';
const A2 = '00000000-0000-4000-8000-000000000202';
const A3 = '00000000-0000-4000-8000-000000000203';
const A4 = '00000000-0000-4000-8000-000000000204';
const A5 = '00000000-0000-4000-8000-000000000205';
const A6 = '00000000-0000-4000-8000-000000000206';

describe('task adapters', () => {
  it('[web:adapt-task] the summary carries priority without a value as "No priority", the dates without time intact and the list status through the group', () => {
    const adapted = toTaskSummary(summary(), CONTEXT);

    expect(adapted).toEqual({
      id: SUB_OPEN,
      ref: 'TASK-12',
      title: 'Replace the shower',
      status: { id: DOING, name: 'Doing', group: 'active', color: 'blue' },
      priority: 'none',
      type: 'bug',
      startDate: '2026-10-27',
      dueDate: '2026-11-09',
      estimateMinutes: 90,
      subtasks: { total: 2, closed: 1 },
      tags: [],
      checklist: { total: 0, closed: 0 },
      fields: {},
      assignee: { id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true },
      blockedBy: 0,
      blocking: 0,
      updatedBy: { id: CODEX, name: 'Codex', kind: 'agent' },
      updatedAt: '2026-11-08T13:00:00.000Z',
      revision: 4,
    });
  });

  it('[web:adapt-task] priority with a value, responsible agent, without assignee and a status the list no longer has', () => {
    expect(toTaskSummary(summary({ priority: 'urgent' }), CONTEXT).priority).toBe('urgent');
    expect(toTaskSummary(summary({ assigneeActorId: CODEX }), CONTEXT).assignee).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(toTaskSummary(summary({ assigneeActorId: null }), CONTEXT).assignee).toBeNull();
    expect(toTaskSummary(summary({ assigneeActorId: GONE }), CONTEXT).assignee).toEqual({ id: GONE, name: 'Unknown actor', kind: 'human' });
    const removed = '00000000-0000-4000-8000-0000000000d9';
    expect(toTaskSummary(summary({ statusId: removed, statusGroup: 'closed' }), CONTEXT).status).toEqual({ id: removed, name: 'Closed', group: 'closed' });
    expect(toTaskSummary(summary({ statusId: TODO, statusGroup: 'not_started' }), CONTEXT).status.group).toBe('not-started');
  });

  it('[web:adapt-task] the detail joins the task, the parent, the subtasks (with the closed ones counted) and the activity, with who created it and who changed it last', () => {
    const view = toTaskView(
      {
        task: task(),
        parent: task({ id: PARENT, ref: 'TASK-3', title: 'Living room renovation', parentTaskId: null }),
        subtasks: [summary(), summary({ id: SUB_DONE, ref: 'TASK-13', statusId: DONE, statusGroup: 'closed' })],
        tags: [],
        checklists: [],
        fieldValues: {},
        links: [],
        recurrence: null,
        activity: activity([
          entry(A1, 'create_task', 1, ACTORS[1], '2026-11-01T10:00:00.000Z', []),
          entry(A2, 'update_task', 5, ACTORS[2], '2026-11-08T14:00:00.000Z', [{ field: 'priority', from: 'normal', to: 'high' }]),
        ]),
      },
      CONTEXT,
      ME,
    );

    expect(view?.listId).toBe(LIST);
    expect(view?.path).toEqual([
      { id: SPACE, name: 'Personal', kind: 'space' },
      { id: LIST, name: 'Home', kind: 'list' },
    ]);
    expect(view?.statuses.map((status) => status.name)).toEqual(['To do', 'Doing', 'Done']);
    expect(view?.detail).toMatchObject({
      id: TASK,
      ref: 'TASK-7',
      title: 'Paint the living room',
      descriptionMd: 'Buy **paint**.',
      status: { id: TODO, name: 'To do', group: 'not-started', color: 'gray' },
      priority: 'high',
      type: 'task',
      startDate: null,
      dueDate: '2026-12-01',
      estimateMinutes: null,
      assignee: { id: CODEX, name: 'Codex', kind: 'agent' },
      createdBy: { id: ANA, name: 'Ana', kind: 'human' },
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedBy: { id: CODEX, name: 'Codex', kind: 'agent' },
      updatedAt: '2026-11-08T14:00:00.000Z',
      revision: 5,
      parent: { ref: 'TASK-3', title: 'Living room renovation' },
      subtasks: { total: 2, closed: 1 },
      favorite: false,
      checklists: [],
      comments: [],
      reminders: [],
      recurrence: null,
      dependencies: [],
      attachments: [],
      tags: [],
      fields: {},
      blockedBy: 0,
      blocking: 0,
    });
    expect(view?.detail.subtaskItems.map((item) => [item.ref, item.status.group])).toEqual([
      ['TASK-12', 'active'],
      ['TASK-13', 'closed'],
    ]);
    expect(view?.detail.activity.map((item) => item.action)).toEqual(['changed priority', 'created the task']);
  });

  it('[web:adapt-task] a task with no parent and no assignee, in a list that disappeared, has no path and no status', () => {
    const view = toTaskView({ task: task({ parentTaskId: null, listId: GONE, assigneeActorId: null }), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);

    expect(view?.detail.assignee).toBeNull();
    expect(view?.detail.parent).toBeNull();
    expect(view?.detail.subtasks).toEqual({ total: 0, closed: 0 });
    expect(view?.path).toEqual([]);
    expect(view?.statuses).toEqual([]);
    expect(view?.detail.status).toEqual({ id: TODO, name: 'Not started', group: 'not-started' });
  });

  it('[web:adapt-task] a task that does not exist or was archived does not open: the panel shows "not found"', () => {
    expect(toTaskView({ task: null, parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME)).toBeNull();
    expect(toTaskView({ task: task({ archivedAt: '2026-11-09T09:00:00.000Z' }), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME)).toBeNull();
  });

  it('[web:adapt-task] the activity writes each change with status and actor names, labels and dates in the Brazilian format', () => {
    const entries = toActivityEntries(
      activity([
        entry(A1, 'create_task', 1, ACTORS[0], '2026-11-01T10:00:00.000Z', []),
        entry(A2, 'update_task', 2, ACTORS[2], '2026-11-02T10:00:00.000Z', [
          { field: 'statusId', from: TODO, to: DOING },
          { field: 'priority', from: null, to: 'urgent' },
          { field: 'dueDate', from: null, to: '2026-10-27' },
          { field: 'estimateMinutes', from: 30, to: 90 },
          { field: 'assigneeActorId', from: ME, to: null },
          { field: 'title', from: 'Old', to: 'New' },
          { field: 'descriptionMd', from: 'a', to: 'b' },
          { field: 'taskType', from: 'task', to: 'research' },
          { field: 'startDate', from: '2026-01-05', to: null },
        ]),
      ]),
      CONTEXT.index.get(LIST)?.statuses ?? [],
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ action, from, to }) => [action, from, to])).toEqual([
      ['changed start date', 'Jan 5, 2026', 'empty'],
      ['changed type', 'Task', 'Research'],
      ['edited the description', null, null],
      ['changed title', 'Old', 'New'],
      ['changed assignee', 'John Doe', 'empty'],
      ['changed estimate', '30 min', '1 h 30 min'],
      ['changed due date', 'empty', 'Oct 27, 2026'],
      ['changed priority', 'No priority', 'Urgent'],
      ['changed status', 'To do', 'Doing'],
      ['created the task', null, null],
    ]);
    expect(entries[0]).toMatchObject({ id: `${A2}-8`, actor: { id: CODEX, kind: 'agent' }, at: '2026-11-02T10:00:00.000Z', session: null });
    expect(entries.at(-1)).toMatchObject({ id: A1, actor: { id: ME, isCurrentUser: true } });
  });

  it('[web:adapt-task] undo, reorder and unexpected values also become readable sentences', () => {
    const entries = toActivityEntries(
      activity([
        entry(A1, 'reorder_task', 2, ACTORS[0], '2026-11-01T10:00:00.000Z', []),
        entry(A2, 'other_operation', 3, ACTORS[0], '2026-11-01T11:00:00.000Z', []),
        entry(A3, 'undo_session', 4, ACTORS[0], '2026-11-01T12:00:00.000Z', [
          { field: 'priority', from: 'urgent', to: null },
          { field: 'descriptionMd', from: 'b', to: 'a' },
        ]),
        entry(A4, 'update_task', 5, ACTORS[0], '2026-11-01T13:00:00.000Z', [
          { field: 'priority', from: 'very high', to: 'high' },
          { field: 'taskType', from: 'epico', to: 'milestone' },
          { field: 'statusId', from: GONE, to: DONE },
          { field: 'estimateMinutes', from: 'a lot', to: 0 },
          { field: 'assigneeActorId', from: GONE, to: ANA },
        ]),
      ]),
      CONTEXT.index.get(LIST)?.statuses ?? [],
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ action, from, to }) => [action, from, to])).toEqual([
      ['changed assignee', 'Unknown actor', 'Ana'],
      ['changed estimate', 'a lot', '0 min'],
      ['changed status', 'removed status', 'Done'],
      ['changed type', 'epico', 'Milestone'],
      ['changed priority', 'very high', 'High'],
      ['restored the description', null, null],
      ['undid the period change to priority', 'Urgent', 'No priority'],
      ['updated the task', null, null],
      ['changed the task position', null, null],
    ]);
  });
});

describe('who changed it last', () => {
  it('[web:adapt-last-changed-by] the summary shows the person who changed it (with the "You" mark, if it is yours) or the agent, through the actors directory', () => {
    const byAgent = toTaskSummary(summary({ updatedByActorId: CODEX }), CONTEXT).updatedBy;
    const byAna = toTaskSummary(summary({ updatedByActorId: ANA }), CONTEXT).updatedBy;
    const byMe = toTaskSummary(summary({ updatedByActorId: ME }), CONTEXT).updatedBy;

    expect(byAgent).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(byAna).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
    expect(byMe).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
  });

  it('[web:adapt-last-changed-by] the summary without who changed it (null) or with an actor the workspace no longer lists falls back to "Unknown actor", without inventing the author', () => {
    expect(toTaskSummary(summary({ updatedByActorId: null }), CONTEXT).updatedBy).toEqual({ id: '', name: 'Unknown actor', kind: 'human' });
    expect(toTaskSummary(summary({ updatedByActorId: GONE }), CONTEXT).updatedBy).toEqual({ id: GONE, name: 'Unknown actor', kind: 'human' });
    expect(toTaskSummary(summary({ assigneeActorId: ME, updatedByActorId: CODEX }), CONTEXT).updatedBy.id).toBe(CODEX);
  });

  it('[web:adapt-last-changed-by] the detail uses updatedByActorId, even when the last activity entry is from another actor', () => {
    const view = toTaskView(
      {
        task: task({ updatedByActorId: ME }),
        parent: null,
        subtasks: [summary({ updatedByActorId: ANA })],
        tags: [],
        checklists: [],
        fieldValues: {},
        links: [],
        recurrence: null,
        activity: activity([entry(A2, 'update_task', 5, ACTORS[2], '2026-11-08T14:00:00.000Z', [{ field: 'priority', from: 'normal', to: 'high' }])]),
      },
      CONTEXT,
      ME,
    );

    expect(view?.detail.updatedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(view?.detail.subtaskItems[0]?.updatedBy).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
  });

  it('[web:adapt-last-changed-by] the detail with null falls back to the task author, with the activity empty or not, and with an author outside the directory it is "Unknown actor"', () => {
    const withoutHistory = toTaskView({ task: task({ updatedByActorId: null }), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);
    const withHistory = toTaskView(
      {
        task: task({ updatedByActorId: null }),
        parent: null,
        subtasks: [],
        tags: [],
        checklists: [],
        fieldValues: {},
        links: [],
        recurrence: null,
        activity: activity([entry(A2, 'update_task', 5, ACTORS[2], '2026-11-08T14:00:00.000Z', [{ field: 'priority', from: 'normal', to: 'high' }])]),
      },
      CONTEXT,
      ME,
    );
    const unknownAuthor = toTaskView({ task: task({ updatedByActorId: null, authorActorId: GONE }), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);

    expect(withoutHistory?.detail.updatedBy).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
    expect(withHistory?.detail.updatedBy).toEqual({ id: ANA, name: 'Ana', kind: 'human' });
    expect(unknownAuthor?.detail.updatedBy).toEqual({ id: GONE, name: 'Unknown actor', kind: 'human' });
  });
});

describe('session in the activity', () => {
  const SESSION = { id: '00000000-0000-4000-8000-000000000301', name: 'Import Obsidian notes' };
  const statuses = CONTEXT.index.get(LIST)?.statuses ?? [];

  it('[web:adapt-session-in-activity] the entry written by an agent session shows the session name, on each changed field and on the creation', () => {
    const entries = toActivityEntries(
      activity([
        entry(A1, 'create_task', 1, ACTORS[2], '2026-11-01T10:00:00.000Z', [], SESSION),
        entry(
          A2,
          'update_task',
          2,
          ACTORS[2],
          '2026-11-02T10:00:00.000Z',
          [
            { field: 'priority', from: null, to: 'urgent' },
            { field: 'title', from: 'a', to: 'b' },
          ],
          SESSION,
        ),
        entry(A3, 'reorder_task', 3, ACTORS[2], '2026-11-03T10:00:00.000Z', [], SESSION),
      ]),
      statuses,
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ action, session }) => [action, session])).toEqual([
      ['changed the task position', SESSION.name],
      ['changed title', SESSION.name],
      ['changed priority', SESSION.name],
      ['created the task', SESSION.name],
    ]);
  });

  it('[web:adapt-session-in-activity] the entry without a session (the person write) keeps session null, next to an entry with a session', () => {
    const entries = toActivityEntries(
      activity([
        entry(A1, 'update_task', 1, ACTORS[0], '2026-11-01T10:00:00.000Z', [{ field: 'title', from: 'a', to: 'b' }]),
        entry(A2, 'update_task', 2, ACTORS[2], '2026-11-02T10:00:00.000Z', [{ field: 'title', from: 'b', to: 'c' }], SESSION),
      ]),
      statuses,
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ actor, session }) => [actor.id, session])).toEqual([
      [CODEX, SESSION.name],
      [ME, null],
    ]);
  });

  it('[web:adapt-session-in-activity] the task panel receives the session name in the detail activity', () => {
    const view = toTaskView(
      {
        task: task(),
        parent: null,
        subtasks: [],
        tags: [],
        checklists: [],
        fieldValues: {},
        links: [],
        recurrence: null,
        activity: activity([entry(A2, 'update_task', 5, ACTORS[2], '2026-11-08T14:00:00.000Z', [{ field: 'priority', from: 'normal', to: 'high' }], SESSION)]),
      },
      CONTEXT,
      ME,
    );

    expect(view?.detail.activity.map((item) => item.session)).toEqual([SESSION.name]);
  });
});

describe('edit task with the expected revision', () => {

  it('[web:revision-conflict] who changed it comes from the last write after your revision; without it in the activity, it stays unknown at the time of the current revision', () => {
    const current = task({ revision: 9, updatedAt: '2026-11-09T12:00:00.000Z' });
    const history = activity([
      entry(A5, 'reorder_task', 8, ACTORS[0], '2026-11-09T11:00:00.000Z', []),
      entry(A6, 'other_operation', 9, ACTORS[0], '2026-11-09T11:30:00.000Z', []),
      entry(A2, 'update_task', null, ACTORS[2], '2026-11-09T11:45:00.000Z', [{ field: 'title', from: 'a', to: 'b' }]),
    ]);

    expect(revisionConflictOf(history, 7, ['priority'], current, ME)).toEqual({
      actor: { id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true },
      at: '2026-11-09T11:30:00.000Z',
      theirChanges: ['position', 'task'],
      yourChanges: ['priority'],
    });
    expect(revisionConflictOf(history, 9, ['title'], current, ME)).toEqual({
      actor: { id: '', name: 'Unknown actor', kind: 'human' },
      at: '2026-11-09T12:00:00.000Z',
      theirChanges: ['task'],
      yourChanges: ['title'],
    });
  });
});

describe('[web-api:summary-with-tags] the tags in the summary and the detail', () => {
  const UI_TAG = ApiTag.parse({ id: TAG_B, name: 'ui', color: 'pink' });
  const BACKEND_TAG = ApiTag.parse({ id: TAG_A, name: 'backend', color: 'blue' });
  const TAGS = [UI_TAG, BACKEND_TAG];

  it('[web-api:summary-with-tags] the task summary carries the tags in the order the API returns them, with id, name and color', () => {
    expect(toTaskSummary(summary({ tags: TAGS }), CONTEXT).tags).toEqual(TAGS);
    expect(toTaskSummary(summary(), CONTEXT).tags).toEqual([]);
  });

  it('[web-api:summary-with-tags] the task detail carries the tags read by their own route, in the order they were applied, and the subtasks their own', () => {
    const view = toTaskView({ task: task(), parent: null, subtasks: [summary({ tags: TAGS })], activity: [], tags: [BACKEND_TAG, UI_TAG], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);

    expect(view?.detail.tags).toEqual([BACKEND_TAG, UI_TAG]);
    expect(view?.detail.subtaskItems[0]?.tags).toEqual(TAGS);
  });

  it('[web-api:summary-with-tags] the summary tag carries nothing beyond the id, the name and the color', () => {
    const adapted = toTaskSummary(summary({ tags: [{ id: TAG_A, name: 'backend', color: 'blue' }] }), CONTEXT);

    expect(Object.keys(adapted.tags[0] ?? {}).sort()).toEqual(['color', 'id', 'name']);
  });
});

describe('[web-api:tag-activity] the tag activity', () => {
  const tagEntry = (id: string, operation: string, detail: unknown) => ({ ...entry(id, operation, null, ACTORS[0], '2026-11-08T15:00:00.000Z', []), detail });

  it('[web-api:tag-activity] adding becomes "added tag" and removing, "removed tag", with the name in to and without from', () => {
    const history = activity([
      tagEntry(A1, 'add_tag', { kind: 'tag', tagId: TAG_A, name: 'backend' }),
      tagEntry(A2, 'remove_tag', { kind: 'tag', tagId: TAG_B, name: 'ui' }),
    ]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map(({ id, action, from, to }) => ({ id, action, from, to }))).toEqual([
      { id: A2, action: 'removed tag', from: null, to: 'ui' },
      { id: A1, action: 'added tag', from: null, to: 'backend' },
    ]);
    expect(entries[0]?.actor).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
  });

  it('[web-api:tag-activity] without the detail (old data) the sentence has no name, without breaking', () => {
    const entries = toActivityEntries(activity([tagEntry(A1, 'add_tag', null)]), [], CONTEXT.actors, ME);

    expect(entries.map(({ action, to }) => ({ action, to }))).toEqual([{ action: 'added tag', to: null }]);
  });
});

describe('[web-api:reminder-activity] the reminder activity', () => {
  it('[web-api:reminder-activity] scheduling a reminder becomes "scheduled a reminder", without from nor to', () => {
    const history = activity([entry(A1, 'add_reminder', null, ACTORS[0], '2026-11-08T15:00:00.000Z', [])]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map(({ id, action, from, to }) => ({ id, action, from, to }))).toEqual([{ id: A1, action: 'scheduled a reminder', from: null, to: null }]);
    expect(entries[0]?.actor).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
  });
});

describe('[web-api:attachments-in-activity] the attachment activity', () => {
  const ATTACHMENT = '00000000-0000-4000-8000-000000000701';
  const withDetail = (id: string, operation: string, name: string) => ({
    ...entry(id, operation, null, ACTORS[0], '2026-11-18T15:00:00.000Z', []),
    detail: { kind: 'attachment', attachmentId: ATTACHMENT, name },
  });

  it('[web-api:attachments-in-activity] attaching becomes "attached" and detaching "removed the attachment", with the file name in to and from null', () => {
    const history = activity([withDetail(A1, 'add_attachment', 'contract.pdf'), withDetail(A2, 'remove_attachment', 'contract.pdf')]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map(({ id, action, from, to }) => ({ id, action, from, to }))).toEqual([
      { id: A2, action: 'removed the attachment', from: null, to: 'contract.pdf' },
      { id: A1, action: 'attached', from: null, to: 'contract.pdf' },
    ]);
    expect(entries[0]?.actor).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
  });

  it('[web-api:attachments-in-activity] the attachment operation without detail does not break: it falls back to "updated the task"', () => {
    const history = activity([entry(A1, 'add_attachment', null, ACTORS[0], '2026-11-18T15:00:00.000Z', [])]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map((item) => [item.action, item.to])).toEqual([['updated the task', null]]);
  });
});

describe('[web-api:comments-outside-activity] the comment is already the timeline', () => {
  it('[web-api:comments-outside-activity] the three comment operations do not appear in the activity, and the other entries stay', () => {
    const history = activity([
      entry(A1, 'create_task', 1, ACTORS[0], '2026-11-08T15:00:00.000Z', []),
      entry(A2, 'add_comment', null, ACTORS[0], '2026-11-08T15:01:00.000Z', []),
      entry(A3, 'edit_comment', null, ACTORS[0], '2026-11-08T15:02:00.000Z', []),
      entry(A4, 'delete_comment', null, ACTORS[0], '2026-11-08T15:03:00.000Z', []),
      entry(A5, 'update_task', 2, ACTORS[1], '2026-11-08T15:04:00.000Z', [{ field: 'title', from: 'Before', to: 'After' }]),
    ]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map((item) => item.action)).toEqual(['changed title', 'created the task']);
  });

  it('[web-api:comments-outside-activity] the comment operations (null revision) do not take part in the revision conflict', () => {
    const history = activity([
      entry(A1, 'add_comment', null, ACTORS[2], '2026-11-08T15:01:00.000Z', []),
      entry(A2, 'edit_comment', null, ACTORS[2], '2026-11-08T15:02:00.000Z', []),
      entry(A3, 'update_task', 8, ACTORS[1], '2026-11-08T15:03:00.000Z', [{ field: 'priority', from: null, to: 'high' }]),
    ]);
    const current = task({ revision: 8, updatedAt: '2026-11-08T15:03:00.000Z' });

    const conflict = revisionConflictOf(history, 7, ['title'], current, ME);

    expect(conflict.actor.name).toBe('Ana');
    expect(conflict.theirChanges).toEqual(['priority']);
  });
});

describe('[web-api:summary-with-checklist] the checklist progress in the summary and the detail', () => {
  const ui1 = { id: '00000000-0000-4000-8000-000000007001', title: 'Review', items: [{ id: '00000000-0000-4000-8000-000000007101', text: 'a', done: true }, { id: '00000000-0000-4000-8000-000000007102', text: 'b', done: false }] };
  const ui2 = { id: '00000000-0000-4000-8000-000000007002', title: 'Delivery', items: [{ id: '00000000-0000-4000-8000-000000007103', text: 'c', done: true }, { id: '00000000-0000-4000-8000-000000007104', text: 'd', done: true }, { id: '00000000-0000-4000-8000-000000007105', text: 'e', done: false }] };

  it('[web-api:summary-with-checklist] the summary maps the API checklist {total, closed}, and the task without a checklist carries 0/0', () => {
    expect(toTaskSummary(summary({ checklist: { total: 5, closed: 2 } }), CONTEXT).checklist).toEqual({ total: 5, closed: 2 });
    expect(toTaskSummary(summary(), CONTEXT).checklist).toEqual({ total: 0, closed: 0 });
  });

  it('[web-api:summary-with-checklist] the detail carries the checklists read and sums the items and the checked ones of all of them', () => {
    const view = toTaskView({ task: task(), parent: null, subtasks: [], activity: [], tags: [], checklists: [ui1, ui2], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);

    expect(view?.detail.checklists).toEqual([ui1, ui2]);
    expect(view?.detail.checklist).toEqual({ total: 5, closed: 3 });
    const without = toTaskView({ task: task(), parent: null, subtasks: [], activity: [], tags: [], checklists: [], fieldValues: {}, links: [], recurrence: null }, CONTEXT, ME);
    expect(without?.detail.checklists).toEqual([]);
    expect(without?.detail.checklist).toEqual({ total: 0, closed: 0 });
  });
});

describe('[web-api:checklist-activity] the activity sentences', () => {
  const CHECKLIST = '00000000-0000-4000-8000-000000007001';
  const detail = (title: string, rest: Record<string, unknown> = {}) => ({ kind: 'checklist', checklistId: CHECKLIST, title, text: null, previousTitle: null, previousText: null, done: null, ...rest });
  const withDetail = (id: string, operation: string, checklist: unknown) => ({ ...entry(id, operation, null, ACTORS[0], '2026-11-08T15:00:00.000Z', []), detail: checklist });

  it('[web-api:checklist-activity] the seven operations become the mock sentence, with the checklist title and the item text in from and to', () => {
    const history = activity([
      withDetail(A1, 'create_checklist', detail('Review')),
      withDetail(A2, 'rename_checklist', detail('Final review', { previousTitle: 'Review' })),
      withDetail(A3, 'add_checklist_item', detail('Final review', { text: 'check' })),
      withDetail(A4, 'update_checklist_item', detail('Final review', { text: 'check', done: true })),
      withDetail(A5, 'update_checklist_item', detail('Final review', { text: 'check', done: false })),
      withDetail(A6, 'update_checklist_item', detail('Final review', { text: 'check everything', previousText: 'check' })),
      withDetail('00000000-0000-4000-8000-000000000207', 'delete_checklist_item', detail('Final review', { text: 'check everything' })),
      withDetail('00000000-0000-4000-8000-000000000208', 'reorder_checklist_items', detail('Final review')),
      withDetail('00000000-0000-4000-8000-000000000209', 'delete_checklist', detail('Final review')),
    ]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map((item) => [item.action, item.from, item.to]).reverse()).toEqual([
      ['created the checklist', null, 'Review'],
      ['renamed the checklist', 'Review', 'Final review'],
      ['added an item to checklist Final review', null, 'check'],
      ['completed an item in checklist Final review', null, 'check'],
      ['reopened an item in checklist Final review', null, 'check'],
      ['edited an item in checklist Final review', 'check', 'check everything'],
      ['deleted an item from checklist Final review', 'check everything', null],
      ['reordered items in checklist Final review', null, null],
      ['deleted the checklist', null, 'Final review'],
    ]);
    expect(entries.every((item) => item.actor.id === ME)).toBe(true);
  });
});

describe('[web-api:organize-activity] the activity of moving and reparenting', () => {
  it('[web-api:organize-activity] move, undo the move and change the parent become generic sentences, without list nor ref, without from nor to', () => {
    const history = activity([
      entry(A1, 'move_tasks', 4, ACTORS[0], '2026-11-08T15:00:00.000Z', []),
      entry(A2, 'undo_move_tasks', 5, ACTORS[0], '2026-11-08T16:00:00.000Z', []),
      entry(A3, 'set_task_parent', 6, ACTORS[1], '2026-11-08T17:00:00.000Z', []),
    ]);

    const entries = toActivityEntries(history, [], CONTEXT.actors, ME);

    expect(entries.map(({ id, action, from, to }) => ({ id, action, from, to }))).toEqual([
      { id: A3, action: 'changed parent task', from: null, to: null },
      { id: A2, action: 'undid the list move', from: null, to: null },
      { id: A1, action: 'moved the task to another list', from: null, to: null },
    ]);
    expect(entries[0]?.actor).toMatchObject({ id: ANA });
    expect(entries[1]?.actor).toMatchObject({ id: ME, isCurrentUser: true });
  });
});

describe('[web-api:batch-activity] the batch and its undo in the activity', () => {
  it('[web-api:batch-activity] one row per core field, "changed" in the batch and "undid the bulk change" in the undo; the entry without a field is left out', () => {
    const entries = toActivityEntries(
      activity([
        entry(A1, 'bulk_update_tasks', 2, ACTORS[0], '2026-11-01T10:00:00.000Z', [
          { field: 'statusId', from: TODO, to: DOING },
          { field: 'priority', from: null, to: 'high' },
        ]),
        entry(A2, 'bulk_update_tasks', 3, ACTORS[0], '2026-11-02T10:00:00.000Z', []),
        entry(A3, 'undo_bulk_update_tasks', 4, ACTORS[0], '2026-11-03T10:00:00.000Z', [{ field: 'priority', from: 'high', to: null }]),
        entry(A4, 'undo_bulk_update_tasks', 5, ACTORS[0], '2026-11-04T10:00:00.000Z', []),
      ]),
      CONTEXT.index.get(LIST)?.statuses ?? [],
      CONTEXT.actors,
      ME,
    );

    expect(entries.map(({ action, from, to }) => [action, from, to])).toEqual([
      ['undid the bulk change to priority', 'High', 'No priority'],
      ['changed priority', 'No priority', 'High'],
      ['changed status', 'To do', 'Doing'],
    ]);
    expect(Object.keys(entries[0] ?? {}).sort()).toEqual(['action', 'actor', 'at', 'from', 'id', 'session', 'to']);
  });
});

describe('the activity and the conflict use the presenter sentences', () => {
  it('[web-api:activity-presenter] the conflict names the fields of whoever wrote afterwards, without repeating, and the entry with several changes becomes one row per field with the id and the position', () => {
    const current = task({ revision: 9, updatedAt: '2026-11-09T12:00:00.000Z' });
    const history = activity([
      entry(A5, 'update_task', 8, ACTORS[1], '2026-11-09T11:00:00.000Z', [
        { field: 'priority', from: 'high', to: 'urgent' },
        { field: 'assigneeActorId', from: null, to: ANA },
      ]),
      entry(A6, 'update_task', 9, ACTORS[1], '2026-11-09T11:30:00.000Z', [{ field: 'priority', from: 'urgent', to: 'normal' }]),
    ]);

    expect(revisionConflictOf(history, 7, ['dueDate', 'estimateMinutes'], current, ME)).toMatchObject({
      theirChanges: ['priority', 'assignee'],
      yourChanges: ['due date', 'estimate'],
    });
    const lines = toActivityEntries(history, CONTEXT.index.get(LIST)?.statuses ?? [], CONTEXT.actors, ME);
    expect(lines.map(({ id, action, from, to }) => [id, action, from, to])).toEqual([
      [`${A6}-0`, 'changed priority', 'Urgent', 'Normal'],
      [`${A5}-1`, 'changed assignee', 'empty', 'Ana'],
      [`${A5}-0`, 'changed priority', 'High', 'Urgent'],
    ]);
  });
});
