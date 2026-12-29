import { StatusId, TaskOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import {
  contentEvent,
  contentOps,
  EMPTY_CONTENT_STATE,
  formerParentIds,
  planContentUndo,
  type ContentEvent,
  type ContentState,
} from './undo-content.ts';
import { planSessionUndo, type SessionTaskActivity } from './undo-session.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(700000 + n).padStart(12, '0')}`;
const TAG = id(1);
const TAG_2 = id(2);
const FIELD = id(3);
const CHECKLIST = id(4);
const ITEM = id(5);
const ITEM_2 = id(6);
const PARENT = id(7);

function state(overrides: Partial<ContentState> = {}): ContentState {
  return { ...EMPTY_CONTENT_STATE, ...overrides };
}

const items = (entries: Record<string, { text: string; done: boolean }>) => new Map(Object.entries(entries));

describe('[core:undo-session-content-domain] events from the activities', () => {
  it('each content operation becomes an event, and the dropdown uses the option id', () => {
    expect(contentEvent('add_tag', null, { tagId: TAG, name: 'a' })).toEqual({ kind: 'tag', tagId: TAG, added: true });
    expect(contentEvent('remove_tag', { tagId: TAG, name: 'a' }, null)).toEqual({ kind: 'tag', tagId: TAG, added: false });
    const text = { fieldId: FIELD, name: 'Notes', type: 'text' };
    expect(contentEvent('set_field_value', { ...text, value: null }, { ...text, value: 'x' })).toEqual({ kind: 'field', fieldId: FIELD, before: null, after: 'x' });
    const number = { fieldId: FIELD, name: 'Points', type: 'number' };
    expect(contentEvent('set_field_value', { ...number, value: 3 }, { ...number, value: null })).toEqual({ kind: 'field', fieldId: FIELD, before: 3, after: null });
    const dropdown = { fieldId: FIELD, name: 'Effort', type: 'dropdown' };
    expect(contentEvent('set_field_value', { ...dropdown, value: null, optionId: null }, { ...dropdown, value: 'Highest', optionId: id(9) })).toEqual({
      kind: 'field',
      fieldId: FIELD,
      before: null,
      after: id(9),
    });
    expect(contentEvent('set_field_value', { ...dropdown, value: 'Highest' }, { ...dropdown, value: 'Highest', optionId: id(9) })).toMatchObject({ before: null });
    expect(contentEvent('create_checklist', null, { checklistId: CHECKLIST, title: 'Plan' })).toEqual({ kind: 'checklist', checklistId: CHECKLIST, title: 'Plan' });
    expect(contentEvent('add_checklist_item', null, { checklistId: CHECKLIST, title: 'Plan', text: 'a', itemId: ITEM })).toEqual({
      kind: 'item_added',
      checklistId: CHECKLIST,
      itemId: ITEM,
      text: 'a',
    });
    const was = { checklistId: CHECKLIST, title: 'Plan', itemId: ITEM, text: 'a', done: false };
    expect(contentEvent('update_checklist_item', was, { ...was, text: 'b', done: true })).toEqual({
      kind: 'item_updated',
      itemId: ITEM,
      before: { text: 'a', done: false },
      after: { text: 'b', done: true },
    });
    expect(contentEvent('set_task_parent', { parentTaskId: null, position: 'a0' }, { parentTaskId: PARENT, position: 'a1' })).toEqual({ kind: 'parent', before: null, after: PARENT });
  });

  it('a payload outside the format throws, and the parents from before are the non-null ones, without repeats', () => {
    expect(() => contentEvent('add_tag', null, { tagId: 'x' })).toThrow();
    const parent = (before: string | null) => ({ operation: 'set_task_parent', before: { parentTaskId: before } });
    expect(formerParentIds([parent(PARENT), parent(null), parent(PARENT), { operation: 'add_tag', before: null }, { operation: 'update_task' }])).toEqual([PARENT]);
  });
});

describe('[core:undo-session-content-domain] the content plan', () => {
  it('tags: the one the session put on goes away, the one it removed comes back if it still exists, and what already came back or never changed does not count', () => {
    const events: ContentEvent[] = [
      { kind: 'tag', tagId: TAG, added: true },
      { kind: 'tag', tagId: TAG_2, added: false },
    ];
    const plan = planContentUndo(events, state({ tagIds: new Set([TAG]), knownTagIds: new Set([TAG, TAG_2]) }));
    expect(plan).toMatchObject({ tagsRemove: [TAG], tagsAdd: [TAG_2], kept: 0 });
    expect(contentOps(plan)).toBe(2);
    expect(contentOps({ ...plan, parent: { parentTaskId: null } })).toBe(3);

    expect(planContentUndo([{ kind: 'tag', tagId: TAG, added: true }], state({ tagIds: new Set([TAG]), editedTagIds: new Set([TAG]) }))).toMatchObject({ tagsRemove: [TAG], kept: 1 });

    const net = planContentUndo(
      [
        { kind: 'tag', tagId: TAG, added: true },
        { kind: 'tag', tagId: TAG, added: false },
      ],
      state(),
    );
    expect(contentOps(net) + net.kept).toBe(0);
    expect(planContentUndo([{ kind: 'tag', tagId: TAG, added: true }], state())).toMatchObject({ tagsRemove: [], kept: 1 });
    expect(planContentUndo([{ kind: 'tag', tagId: TAG, added: false }], state())).toMatchObject({ tagsAdd: [], kept: 1 });
    expect(planContentUndo([{ kind: 'tag', tagId: TAG, added: false }], state({ tagIds: new Set([TAG]) }))).toMatchObject({ tagsAdd: [], kept: 1 });
  });

  it('fields: goes back to the value from before the first write if the current one is the last write\'s; changed later, an option that vanished or a field that no longer exists do not come back', () => {
    const write = (before: string | null, after: string | null): ContentEvent => ({ kind: 'field', fieldId: FIELD, before, after });
    const field = (current: string | null, canSet = true) => state({ fields: new Map([[FIELD, { current, canSet: () => canSet }]]) });
    expect(planContentUndo([write(null, 'a'), write('a', 'b')], field('b')).fields).toEqual([{ fieldId: FIELD, value: null }]);
    expect(planContentUndo([write(null, 'a')], field('other'))).toMatchObject({ fields: [], kept: 1 });
    expect(planContentUndo([write('x', 'y')], field('y', false))).toMatchObject({ fields: [], kept: 1 });
    expect(planContentUndo([write(null, 'a')], state())).toMatchObject({ fields: [], kept: 0 });
    expect(planContentUndo([write(null, 'a'), write('a', null)], field(null))).toMatchObject({ fields: [], kept: 0 });
  });

  it('items: the one created by the session is deleted if it stayed as the session left it; the renamed and the marked ones each go back to their value, if the person did not touch them', () => {
    const added: ContentEvent = { kind: 'item_added', checklistId: CHECKLIST, itemId: ITEM, text: 'new' };
    const checklist = (entries: Record<string, { text: string; done: boolean }>) => state({ checklists: new Map([[CHECKLIST, { title: 'Plan', items: items(entries) }]]) });
    expect(planContentUndo([added], checklist({ [ITEM]: { text: 'new', done: false } })).itemsDelete).toEqual([ITEM]);
    const marked: ContentEvent = { kind: 'item_updated', itemId: ITEM, before: { text: 'new', done: false }, after: { text: 'new', done: true } };
    expect(planContentUndo([added, marked], checklist({ [ITEM]: { text: 'new', done: true } })).itemsDelete).toEqual([ITEM]);
    expect(planContentUndo([added], checklist({ [ITEM]: { text: 'the person changed it', done: false } }))).toMatchObject({ itemsDelete: [], kept: 1 });
    expect(planContentUndo([added], checklist({ [ITEM]: { text: 'new', done: true } }))).toMatchObject({ itemsDelete: [], kept: 1 });
    expect(planContentUndo([added], checklist({}))).toMatchObject({ itemsDelete: [], kept: 0 });

    const renamed: ContentEvent = { kind: 'item_updated', itemId: ITEM_2, before: { text: 'before', done: false }, after: { text: 'after', done: true } };
    const both = planContentUndo([renamed], checklist({ [ITEM_2]: { text: 'after', done: true } }));
    expect(both.itemsRestore).toEqual([{ itemId: ITEM_2, text: 'before', done: false }]);
    const textOnly = planContentUndo([renamed], checklist({ [ITEM_2]: { text: 'after', done: false } }));
    expect(textOnly).toMatchObject({ itemsRestore: [{ itemId: ITEM_2, text: 'before', done: null }], kept: 1 });
    const doneOnly = planContentUndo([renamed], checklist({ [ITEM_2]: { text: 'other', done: true } }));
    expect(doneOnly).toMatchObject({ itemsRestore: [{ itemId: ITEM_2, text: null, done: false }], kept: 1 });
    expect(planContentUndo([renamed], checklist({ [ITEM_2]: { text: 'x', done: false } }))).toMatchObject({ itemsRestore: [], kept: 2 });
    const renameOnly: ContentEvent = { kind: 'item_updated', itemId: ITEM_2, before: { text: 'a', done: false }, after: { text: 'b', done: false } };
    expect(planContentUndo([renameOnly], checklist({ [ITEM_2]: { text: 'b', done: false } })).itemsRestore).toEqual([{ itemId: ITEM_2, text: 'a', done: null }]);
    const onlyDone: ContentEvent = { kind: 'item_updated', itemId: ITEM_2, before: { text: 'a', done: false }, after: { text: 'a', done: true } };
    expect(planContentUndo([onlyDone], checklist({ [ITEM_2]: { text: 'a', done: true } })).itemsRestore).toEqual([{ itemId: ITEM_2, text: null, done: false }]);
    expect(planContentUndo([renamed], checklist({}))).toMatchObject({ itemsRestore: [], kept: 0 });
  });

  it('checklist created by the session: deleted if it is empty and has its title; with another\'s item, or renamed, it stays', () => {
    const created: ContentEvent = { kind: 'checklist', checklistId: CHECKLIST, title: 'Plan' };
    const added: ContentEvent = { kind: 'item_added', checklistId: CHECKLIST, itemId: ITEM, text: 'a' };
    const withItems = (title: string, entries: Record<string, { text: string; done: boolean }>) =>
      state({ checklists: new Map([[CHECKLIST, { title, items: items(entries) }]]) });
    expect(planContentUndo([created], withItems('Plan', {})).checklistsDelete).toEqual([CHECKLIST]);
    const full = planContentUndo([created, added], withItems('Plan', { [ITEM]: { text: 'a', done: false } }));
    expect(full).toMatchObject({ itemsDelete: [ITEM], checklistsDelete: [CHECKLIST], kept: 0 });
    expect(planContentUndo([created, added], withItems('Plan', { [ITEM]: { text: 'a', done: false }, [ITEM_2]: { text: 'from the person', done: false } }))).toMatchObject({ checklistsDelete: [], kept: 1 });
    expect(planContentUndo([created], withItems('Renamed', {}))).toMatchObject({ checklistsDelete: [], kept: 1 });
    expect(planContentUndo([created], state())).toMatchObject({ checklistsDelete: [], kept: 0 });
  });

  it('parent: goes back to the one from before (or to top level) if it is the one the session set and the one from before still accepts the task; otherwise it stays', () => {
    const moved = (before: string | null, after: string | null): ContentEvent => ({ kind: 'parent', before, after });
    const parent = (current: string | null, usable: string[] = []) => state({ parent: { current, usable: new Set(usable) } });
    expect(planContentUndo([moved(null, PARENT)], parent(PARENT)).parent).toEqual({ parentTaskId: null });
    expect(planContentUndo([moved(PARENT, null)], parent(null, [PARENT])).parent).toEqual({ parentTaskId: PARENT });
    expect(planContentUndo([moved(null, PARENT), moved(PARENT, TAG)], parent(TAG)).parent).toEqual({ parentTaskId: null });
    expect(planContentUndo([moved(PARENT, null)], parent(null))).toMatchObject({ parent: null, kept: 1 });
    expect(planContentUndo([moved(null, PARENT)], parent(TAG))).toMatchObject({ parent: null, kept: 1 });
    expect(planContentUndo([moved(null, PARENT), moved(PARENT, null)], parent(null))).toMatchObject({ parent: null, kept: 0 });
  });
});

describe('[core:undo-session-content-domain] the task in the session\'s plan', () => {
  const TASK_ID = id(50);
  const LIST = id(51);
  const task = (revision: number) =>
    TaskOutput.parse({
      id: TASK_ID,
      workspaceId: id(52),
      ref: 'TASK-9',
      title: 'Task',
      descriptionMd: '',
      listId: LIST,
      parentTaskId: null,
      statusId: StatusId.parse(id(53)),
      taskType: 'task',
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      position: 'a0',
      revision,
      authorActorId: id(54),
      updatedByActorId: id(54),
      createdAt: '2026-11-09T10:00:00.000Z',
      updatedAt: '2026-11-09T10:00:00.000Z',
      archivedAt: null,
    });
  const addTag = (n: number, revision: number): SessionTaskActivity => ({ id: id(60 + n), operation: 'add_tag', itemId: TASK_ID, before: null, after: { tagId: TAG, name: 'a' }, revision });
  const run = (activities: SessionTaskActivity[], revision: number, content?: ContentState) =>
    planSessionUndo({
      activities,
      tasks: [task(revision)],
      deletedIds: new Set(),
      compensated: new Set(),
      children: [],
      statusIds: new Set(),
      ...(content === undefined ? {} : { content: new Map([[TASK_ID, content]]) }),
    });

  it('content only: restore with the plan; with nothing to undo, preserve; the part changed later gets a second row, preserve', () => {
    const [restore] = run([addTag(1, 2)], 2, state({ tagIds: new Set([TAG]) })).items;
    expect(restore).toMatchObject({ effect: 'restore', reason: 'changed_by_session', content: { tagsRemove: [TAG] }, restore: { before: {}, after: {} } });

    expect(run([addTag(1, 2)], 2, state()).items).toMatchObject([{ effect: 'preserve', reason: 'changed_after_session', content: null }]);
    expect(run([addTag(1, 2)], 2).items).toMatchObject([{ effect: 'preserve', reason: 'changed_after_session' }]);

    const field: SessionTaskActivity = {
      id: id(70),
      operation: 'set_field_value',
      itemId: TASK_ID,
      before: { fieldId: FIELD, type: 'text', name: 'N', value: null },
      after: { fieldId: FIELD, type: 'text', name: 'N', value: 'x' },
      revision: 3,
    };
    const partial = run([addTag(1, 2), field], 3, state({ tagIds: new Set([TAG]), fields: new Map([[FIELD, { current: 'other', canSet: () => true }]]) }));
    expect(partial.items).toMatchObject([
      { effect: 'restore', content: { tagsRemove: [TAG], kept: 1 } },
      { effect: 'preserve', reason: 'changed_after_session', restore: null, content: null },
    ]);
  });

  it('with a core field and content, the restore carries both; a revision different from the last write preserves the whole task', () => {
    const update: SessionTaskActivity = { id: id(80), operation: 'update_task', itemId: TASK_ID, before: { title: 'Before' }, revision: 2 };
    const [both] = run([update, { ...addTag(2, 3) }], 3, state({ tagIds: new Set([TAG]) })).items;
    expect(both).toMatchObject({ effect: 'restore', restore: { after: { title: 'Before' } }, content: { tagsRemove: [TAG] } });
    const [onlyCore] = run([update, addTag(2, 3)], 3, state()).items;
    expect(onlyCore).toMatchObject({ effect: 'restore', restore: { after: { title: 'Before' } }, content: { tagsRemove: [] } });
    expect(run([update, addTag(2, 3)], 9, state({ tagIds: new Set([TAG]) })).items).toMatchObject([{ effect: 'preserve', reason: 'changed_after_session' }]);
  });
});
