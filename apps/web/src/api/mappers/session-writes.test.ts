import { it, expect, describe } from 'vitest';
import { ListSessionWritesOutput, HierarchyOutput } from '@physalis/contracts';

import { createApiClient } from '../core/client';
import { fetchSessionWritesPage, SESSION_WRITES_PAGE_SIZE } from '../endpoints/session-writes';
import type { SessionWritesContext } from '../presenters/session-writes';
import { actorDirectory } from './actors';
import { hierarchyIndex } from './hierarchy';
import { nextWritesPageOf, toSessionChanges, locationOf, sessionTotalsOf } from './session-writes';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SESSION = '00000000-0000-4000-8000-000000000301';
const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
const GONE = '00000000-0000-4000-8000-0000000000c9';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOING = '00000000-0000-4000-8000-0000000000d2';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Home',
          folders: [],
          lists: [
            {
              id: LIST_IN_FOLDER,
              name: 'Renovation',
              openCount: 2,
              statuses: [
                { id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true },
                { id: DOING, name: 'In progress', color: 'blue', group: 'active', isDefault: true },
              ],
              docs: [],
            },
          ],
          docs: [],
        },
      ],
      lists: [{ id: LIST_IN_SPACE, name: 'Readings', openCount: 0, statuses: [], docs: [] }],
      docs: [],
    },
  ],
});
const CONTEXT: SessionWritesContext = {
  hierarchy: HIERARCHY,
  index: hierarchyIndex(HIERARCHY),
  actors: actorDirectory(
    [
      { id: ME, kind: 'user', name: 'John Doe' },
      { id: CODEX, kind: 'agent', name: 'Codex' },
    ],
    ME,
  ),
};

let sequence = 0;

function id(prefix: string): string {
  sequence += 1;
  return `${prefix}-0000-4000-8000-${String(sequence).padStart(12, '0')}`.padStart(36, '0');
}

type Target = { kind: string; ref?: string | null; name: string; spaceId?: string | null; folderId?: string | null; listId?: string | null };

function write(operation: string, target: Target, changes: unknown[] = [], overrides: Record<string, unknown> = {}) {
  const targetId = id('00000000');
  return {
    id: id('00000000'),
    operation,
    createdAt: '2026-11-09T14:12:30.000Z',
    target: { id: targetId, ref: null, spaceId: null, folderId: null, listId: null, ...target },
    changes,
    move: null,
    ...overrides,
  };
}

function page(items: unknown[], nextCursor: string | null = null, totals: unknown[] = []): ListSessionWritesOutput {
  return ListSessionWritesOutput.parse({ items, nextCursor, totals });
}

function only(item: unknown, context: SessionWritesContext = CONTEXT) {
  const [change] = toSessionChanges([page([item])], context);
  if (change === undefined) throw new Error('write without row');
  return change;
}

describe('session writes', () => {
  it('reads GET /agent-sessions/{id}/writes with the page limit and no cursor on the first, and the cursor of the previous one on the next ones', async () => {
    const urls: string[] = [];
    const api = createApiClient({
      fetch: (input) => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(new Response(JSON.stringify({ items: [], nextCursor: 'p3', totals: [] }), { status: 200 }));
      },
    });

    const first = await fetchSessionWritesPage(api, WS, SESSION, null);
    await fetchSessionWritesPage(api, WS, SESSION, 'p2');

    expect(urls).toEqual([
      `/api/workspaces/${WS}/agent-sessions/${SESSION}/writes?limit=${String(SESSION_WRITES_PAGE_SIZE)}`,
      `/api/workspaces/${WS}/agent-sessions/${SESSION}/writes?limit=${String(SESSION_WRITES_PAGE_SIZE)}&cursor=p2`,
    ]);
    expect(nextWritesPageOf(first)).toBe('p3');
    expect(nextWritesPageOf(page([]))).toBeNull();
  });

  it('[web:session-writes] creating space, folder, list and task becomes "created", with the target type, the current name and the ref only on the task', () => {
    const changes = toSessionChanges(
      [
        page([
          write('create_space', { kind: 'space', name: 'Studies' }),
          write('create_folder', { kind: 'folder', name: 'Home', spaceId: SPACE }),
          write('create_list', { kind: 'list', name: 'Renovation', spaceId: SPACE, folderId: FOLDER }),
          write('create_task', { kind: 'task', ref: 'TASK-41', name: 'Quote the floor', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER }),
        ]),
      ],
      CONTEXT,
    );

    expect(changes.map((change) => [change.kind, change.action, change.ref, change.title, change.detail])).toEqual([
      ['space', 'created', null, 'Studies', null],
      ['folder', 'created', null, 'Home', null],
      ['list', 'created', null, 'Renovation', null],
      ['task', 'created', 'TASK-41', 'Quote the floor', null],
    ]);
  });

  it('[web:session-writes] changing a task becomes "updated", with the ref and the title', () => {
    const change = only(write('update_task', { kind: 'task', ref: 'TASK-7', name: 'Replace the shower', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER }, [{ field: 'priority', from: null, to: 'high' }]));

    expect(change).toMatchObject({ kind: 'task', action: 'updated', ref: 'TASK-7', title: 'Replace the shower' });
  });

  it('[web:session-writes] the time is the write time, not the session start, and the id is the activity id', () => {
    const item = write('create_task', { kind: 'task', ref: 'TASK-1', name: 'x', spaceId: SPACE, listId: LIST_IN_SPACE }, [], { createdAt: '2026-11-09T14:47:05.000Z' });

    const change = only(item);

    expect(change.at).toBe('2026-11-09T14:47:05.000Z');
    expect(change.id).toBe(item.id);
  });

  it('[web:session-writes] the place comes from the hierarchy: the task in the list, the list in the folder or in the space, the folder in the space, and the space with no place', () => {
    const place = (target: Target) => locationOf(page([write('create_task', target)]).items[0]?.target ?? fail(), HIERARCHY);

    expect(place({ kind: 'task', name: 't', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER })).toBe('Personal › Home › Renovation');
    expect(place({ kind: 'task', name: 't', spaceId: SPACE, folderId: null, listId: LIST_IN_SPACE })).toBe('Personal › Readings');
    expect(place({ kind: 'list', name: 'l', spaceId: SPACE, folderId: FOLDER })).toBe('Personal › Home');
    expect(place({ kind: 'list', name: 'l', spaceId: SPACE, folderId: null })).toBe('Personal');
    expect(place({ kind: 'folder', name: 'f', spaceId: SPACE })).toBe('Personal');
    expect(place({ kind: 'space', name: 's' })).toBe('');
  });

  it('[web:session-writes] a place the hierarchy does not have (a node that disappeared) or that the write does not carry stays empty, without an invented name', () => {
    const goneList = only(write('create_task', { kind: 'task', ref: 'TASK-2', name: 'x', spaceId: SPACE, listId: GONE }));
    const noPlace = only(write('create_task', { kind: 'task', ref: 'TASK-3', name: 'x' }));
    const orphanList = only(write('create_list', { kind: 'list', name: 'x' }));
    const orphanFolder = only(write('create_folder', { kind: 'folder', name: 'x' }));

    expect([goneList.location, noPlace.location, orphanList.location, orphanFolder.location]).toEqual(['', '', '', '']);
  });

  it('[web:session-writes] the sentence of what changed uses the list status names, the interface labels and the dates in the Brazilian format', () => {
    const item = write(
      'update_task',
      { kind: 'task', ref: 'TASK-7', name: 'x', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER },
      [
        { field: 'statusId', from: TODO, to: DOING },
        { field: 'priority', from: null, to: 'urgent' },
        { field: 'taskType', from: 'task', to: 'bug' },
        { field: 'startDate', from: null, to: '2026-11-03' },
        { field: 'dueDate', from: '2026-11-10', to: '2026-11-12' },
        { field: 'estimateMinutes', from: 30, to: 90 },
        { field: 'assigneeActorId', from: null, to: ME },
        { field: 'title', from: 'Shower', to: 'Replace the shower' },
      ],
    );

    expect(only(item).detail).toBe(
      'status from To do to In progress, priority from No priority to Urgent, type from Task to Bug, start date from empty to Nov 3, 2026, ' +
        'due date from Nov 10, 2026 to Nov 12, 2026, estimate from 30 min to 1 h 30 min, assignee from empty to John Doe, and title from Shower to Replace the shower',
    );
  });

  it('[web:session-writes] the pages join from the most recent write to the oldest, without repeating a write that appears on two pages', () => {
    const newest = write('create_task', { kind: 'task', ref: 'TASK-3', name: 'c' });
    const middle = write('create_task', { kind: 'task', ref: 'TASK-2', name: 'b' });
    const oldest = write('create_space', { kind: 'space', name: 'a' });

    const changes = toSessionChanges([page([newest, middle], 'p2'), page([middle, oldest])], CONTEXT);

    expect(changes.map((change) => change.title)).toEqual(['c', 'b', 'a']);
  });

  it('[web:session-writes] without writes, the list is empty', () => {
    expect(toSessionChanges([page([])], CONTEXT)).toEqual([]);
    expect(toSessionChanges([], CONTEXT)).toEqual([]);
  });
});

describe('[web-api:session-totals] session totals for the summary', () => {
  it('[web-api:session-totals] sums per action from totals: created, changed (the doc that received text too) and commented', () => {
    const first = page(
      [],
      'p2',
      [
        { operation: 'add_comment', count: 3 },
        { operation: 'append_to_doc', count: 2 },
        { operation: 'create_doc', count: 1 },
        { operation: 'create_folder', count: 1 },
        { operation: 'create_list', count: 2 },
        { operation: 'create_space', count: 1 },
        { operation: 'create_task', count: 80 },
        { operation: 'update_task', count: 15 },
      ],
    );

    expect(sessionTotalsOf([first])).toEqual({ created: 85, updated: 17, commented: 3, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 });
  });

  it('[web-api:session-totals] the first page, the most recent, counts: the next ones (already old) do not add up, nor the list of writes', () => {
    const first = page([write('create_task', { kind: 'task', ref: 'TASK-3', name: 'c' })], 'p2', [{ operation: 'create_task', count: 51 }]);
    const second = page([write('create_task', { kind: 'task', ref: 'TASK-1', name: 'a' })], null, [{ operation: 'create_task', count: 49 }]);

    expect(sessionTotalsOf([first, second])).toEqual({ created: 51, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 });
  });

  it('[web-api:session-totals] an empty session, or one with no loaded page, gives zeros', () => {
    expect(sessionTotalsOf([page([])])).toEqual({ created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 });
    expect(sessionTotalsOf([])).toEqual({ created: 0, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 });
  });

  it('[web:agent-operation-rename] the renames have their own count, and the content, link, repetition and reminder writes count as changes', () => {
    const first = page(
      [],
      null,
      [
        { operation: 'add_link', count: 2 },
        { operation: 'add_reminder', count: 1 },
        { operation: 'add_tag', count: 4 },
        { operation: 'create_checklist', count: 1 },
        { operation: 'remove_link', count: 2 },
        { operation: 'rename_doc', count: 1 },
        { operation: 'rename_folder', count: 2 },
        { operation: 'rename_list', count: 3 },
        { operation: 'rename_space', count: 1 },
        { operation: 'set_recurrence', count: 1 },
        { operation: 'update_task', count: 5 },
      ],
    );

    expect(sessionTotalsOf([first])).toEqual({ created: 0, updated: 16, commented: 0, renamed: 7, archived: 0, trashed: 0, restored: 0, moved: 0 });
  });
});

function fail(): never {
  throw new Error('invalid test write');
}

describe('[web-api:session-with-agent-comment] agent comment in the session', () => {
  it('[web-api:session-with-agent-comment] the add_comment write becomes "commented" on the task, with the ref, the title and the place, without a change sentence', () => {
    const change = only(write('add_comment', { kind: 'task', ref: 'TASK-9', name: 'Quote the floor', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER }));

    expect(change).toMatchObject({ kind: 'task', action: 'commented', ref: 'TASK-9', title: 'Quote the floor', location: 'Personal › Home › Renovation', detail: null });
  });
});

describe('[web-api:session-with-agent-doc] agent doc in the session', () => {
  const doc = (operation: string, location: { spaceId: string; folderId?: string | null; listId?: string | null }, ref = 'DOC-3') =>
    write(operation, { kind: 'doc', ref, name: 'Meeting notes', folderId: null, listId: null, ...location });

  it('[web-api:session-with-agent-doc] creating the doc becomes "created" with kind doc, the ref DOC-n and the title', () => {
    expect(only(doc('create_doc', { spaceId: SPACE }))).toMatchObject({ kind: 'doc', action: 'created', ref: 'DOC-3', title: 'Meeting notes', detail: null });
  });

  it('[web-api:session-with-agent-doc] appending text to a doc becomes "updated" without a change sentence, and edit_doc becomes "updated" with its label', () => {
    expect(only(doc('append_to_doc', { spaceId: SPACE }))).toMatchObject({ kind: 'doc', action: 'updated', ref: 'DOC-3', detail: null });
    expect(only(doc('edit_doc', { spaceId: SPACE }))).toMatchObject({ kind: 'doc', action: 'updated', ref: 'DOC-3', detail: 'text edited' });
  });

  it('[web-api:session-with-agent-doc] the doc place is the deepest level of its location: the list (with the folder), the folder or the space', () => {
    const place = (location: { spaceId: string; folderId?: string | null; listId?: string | null }) => only(doc('create_doc', location)).location;

    expect(place({ spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER })).toBe('Personal › Home › Renovation');
    expect(place({ spaceId: SPACE, listId: LIST_IN_SPACE })).toBe('Personal › Readings');
    expect(place({ spaceId: SPACE, folderId: FOLDER })).toBe('Personal › Home');
    expect(place({ spaceId: SPACE })).toBe('Personal');
    expect(place({ spaceId: SPACE, listId: GONE })).toBe('');
  });

  it('[web-api:session-with-agent-doc] the doc whose location the hierarchy no longer has stays without a place, and the task and the container stay as before', () => {
    const [orphan] = page([doc('create_doc', { spaceId: GONE })]).items;

    expect(orphan === undefined ? null : locationOf(orphan.target, HIERARCHY)).toBe('');
    expect(only(write('create_task', { kind: 'task', ref: 'TASK-2', name: 'Task', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER })).location).toBe('Personal › Home › Renovation');
    expect(only(write('create_list', { kind: 'list', name: 'Readings 2', spaceId: SPACE, folderId: FOLDER })).location).toBe('Personal › Home');
  });
});

describe('the session sentences use the presenter', () => {
  it('[web-api:activity-presenter] the write carries the place with the presenter separator and what changed in the presenter sentence, joined by a comma and "e"', () => {
    const item = write(
      'update_task',
      { kind: 'task', ref: 'TASK-1', name: 'x', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER },
      [
        { field: 'priority', from: null, to: 'high' },
        { field: 'descriptionMd', from: 'a', to: 'b' },
      ],
    );

    expect(only(item).location).toBe('Personal › Home › Renovation');
    expect(only(item).detail).toBe('priority from No priority to High and description');
  });
});

describe('[web:agent-operation-rename] the renames and the new writes in the session list', () => {
  const renamed = (operation: string, target: Target, from: string, to: string) => write(operation, target, [{ field: 'title', from, to }]);

  it('[web:agent-operation-rename] renaming a space, folder, list and doc becomes "renamed", with the current name as the title, the place and the sentence with the name from before and the current one', () => {
    const changes = toSessionChanges(
      [
        page([
          renamed('rename_space', { kind: 'space', name: 'Personal 2027' }, 'Personal', 'Personal 2027'),
          renamed('rename_folder', { kind: 'folder', name: 'New home', spaceId: SPACE }, 'Home', 'New home'),
          renamed('rename_list', { kind: 'list', name: 'General renovation', spaceId: SPACE, folderId: FOLDER }, 'Renovation', 'General renovation'),
          renamed('rename_doc', { kind: 'doc', ref: 'DOC-3', name: 'Final minutes', spaceId: SPACE, folderId: null, listId: LIST_IN_SPACE }, 'Minutes', 'Final minutes'),
        ]),
      ],
      CONTEXT,
    );

    expect(changes.map((change) => [change.kind, change.action, change.ref, change.title, change.location, change.detail])).toEqual([
      ['space', 'renamed', null, 'Personal 2027', '', 'from "Personal" to "Personal 2027"'],
      ['folder', 'renamed', null, 'New home', 'Personal', 'from "Home" to "New home"'],
      ['list', 'renamed', null, 'General renovation', 'Personal › Home', 'from "Renovation" to "General renovation"'],
      ['doc', 'renamed', 'DOC-3', 'Final minutes', 'Personal › Readings', 'from "Minutes" to "Final minutes"'],
    ]);
  });

  it('[web:agent-operation-rename] the tag the agent created by name is a creation of kind tag, with the name it was created with, no ref and no place; it counts as created in the totals', () => {
    const change = only(write('create_tag', { kind: 'tag', name: 'urgent' }));

    expect(change).toMatchObject({ kind: 'tag', action: 'created', ref: null, title: 'urgent', location: '', detail: null });
    expect(sessionTotalsOf([page([], null, [{ operation: 'create_tag', count: 2 }, { operation: 'create_task', count: 1 }])])).toEqual({ created: 3, updated: 0, commented: 0, renamed: 0, archived: 0, trashed: 0, restored: 0, moved: 0 });
  });

  it('[web:agent-operation-rename] a rename without both names as text has no sentence, inventing nothing', () => {
    expect(only(write('rename_space', { kind: 'space', name: 'x' })).detail).toBeNull();
    expect(only(write('rename_space', { kind: 'space', name: 'x' }, [{ field: 'title', from: null, to: 'x' }])).detail).toBeNull();
  });

  it('[web:agent-operation-rename] each content, link, recurrence and reminder write becomes "updated" with the operation label', () => {
    const task = { kind: 'task', ref: 'TASK-7', name: 'Replace the shower', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER };
    const operations = [
      ['add_tag', 'tag added'],
      ['remove_tag', 'tag removed'],
      ['set_field_value', 'custom field updated'],
      ['create_checklist', 'checklist created'],
      ['add_checklist_item', 'item added to checklist'],
      ['update_checklist_item', 'checklist item updated'],
      ['set_task_parent', 'parent task changed'],
      ['add_link', 'link created'],
      ['remove_link', 'link removed'],
      ['set_recurrence', 'recurrence changed'],
      ['add_reminder', 'reminder added'],
      ['remove_reminder', 'reminder removed'],
    ] as const;

    for (const [operation, label] of operations) {
      expect(only(write(operation, task)), operation).toMatchObject({ kind: 'task', action: 'updated', ref: 'TASK-7', detail: label });
    }
  });

  it('[web:agent-operation-rename] the field-by-field change wins over the label, and the creations, the comment and the append to a doc stay without a sentence', () => {
    const task = { kind: 'task', ref: 'TASK-7', name: 'x', spaceId: SPACE, folderId: FOLDER, listId: LIST_IN_FOLDER };
    expect(only(write('update_task', task, [{ field: 'priority', from: null, to: 'high' }])).detail).toBe('priority from No priority to High');
    expect(only(write('update_task', task)).detail).toBeNull();
    expect(only(write('add_comment', task)).detail).toBeNull();
    expect(only(write('append_to_doc', { kind: 'doc', ref: 'DOC-3', name: 'Notes', spaceId: SPACE })).detail).toBeNull();
  });
});

describe('[web-api:subfolders] the place of a session write with nested folders', () => {
  const L1 = '00000000-0000-4000-8000-0000000001b1';
  const L2 = '00000000-0000-4000-8000-0000000001b2';
  const L3 = '00000000-0000-4000-8000-0000000001b3';
  const L4 = '00000000-0000-4000-8000-0000000001b4';
  const DEEP_LIST = '00000000-0000-4000-8000-0000000001c1';
  const MIDDLE_LIST = '00000000-0000-4000-8000-0000000001c2';
  const folder = (folderId: string, name: string, folders: unknown[], lists: unknown[] = []) => ({ id: folderId, name, folders, lists, docs: [] });
  const list = (listId: string, name: string) => ({ id: listId, name, openCount: 0, statuses: [], docs: [] });
  const NESTED = HierarchyOutput.parse({
    spaces: [
      {
        id: SPACE,
        name: 'Work',
        folders: [
          folder(L1, 'Clients', [
            folder(L2, 'Active', [folder(L3, 'Acme', [folder(L4, 'Contracts', [], [list(DEEP_LIST, 'Renewals')])])], [list(MIDDLE_LIST, 'Deliveries')]),
          ]),
        ],
        lists: [],
        docs: [],
      },
    ],
  });
  const place = (operation: string, target: Target) => locationOf(page([write(operation, target)]).items[0]?.target ?? fail(), NESTED);

  it('[web-api:subfolders] a folder created inside a subfolder shows the whole path of its parent; at the first level, the space', () => {
    expect(place('create_folder', { kind: 'folder', name: 'New', spaceId: SPACE, folderId: L2 })).toBe('Work › Clients › Active');
    expect(place('create_folder', { kind: 'folder', name: 'New', spaceId: SPACE, folderId: L3 })).toBe('Work › Clients › Active › Acme');
    expect(place('create_folder', { kind: 'folder', name: 'New', spaceId: SPACE, folderId: null })).toBe('Work');
  });

  it('[web-api:subfolders] a list, a task and a doc deep in the tree show every folder above them', () => {
    expect(place('create_list', { kind: 'list', name: 'New', spaceId: SPACE, folderId: L4 })).toBe('Work › Clients › Active › Acme › Contracts');
    expect(place('create_list', { kind: 'list', name: 'New', spaceId: SPACE, folderId: L2 })).toBe('Work › Clients › Active');
    expect(place('create_task', { kind: 'task', name: 't', spaceId: SPACE, folderId: L4, listId: DEEP_LIST })).toBe('Work › Clients › Active › Acme › Contracts › Renewals');
    expect(place('create_doc', { kind: 'doc', name: 'd', spaceId: SPACE, folderId: L3 })).toBe('Work › Clients › Active › Acme');
    expect(place('create_doc', { kind: 'doc', name: 'd', spaceId: SPACE, folderId: L2, listId: MIDDLE_LIST })).toBe('Work › Clients › Active › Deliveries');
  });
});
