import { HierarchyOutput, ReferencedItem } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { hierarchyIndex } from './hierarchy';
import { itemLocationOf, itemTitleOf, toItemLinkTarget, toMentionOption, type PlaceContext } from './mention-candidates';

const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const GONE_LIST = '00000000-0000-4000-8000-0000000000c9';
const TODO = '00000000-0000-4000-8000-0000000000d1';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const TASK_A = '00000000-0000-4000-8000-000000000101';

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
          lists: [{ id: LIST, name: 'Renovation', openCount: 1, statuses: [{ id: TODO, name: 'To do', color: 'gray', group: 'not_started', isDefault: true }], docs: [] }],
          docs: [],
        },
      ],
      lists: [],
      docs: [],
    },
  ],
});
const CONTEXT: PlaceContext = { hierarchy: HIERARCHY, index: hierarchyIndex(HIERARCHY) };

const task = (listId = LIST) => ReferencedItem.parse({ kind: 'task', id: TASK_A, ref: 'TASK-7', title: 'Paint the living room', listId, statusId: TODO, statusGroup: 'not_started' });
const doc = (title: string, location: { kind: string; id: string }) => ReferencedItem.parse({ kind: 'doc', id: DOC_A, ref: 'DOC-3', title, location });

describe('[web:mention-candidates-endpoint] the candidate mappers', () => {
  it('[web:mention-candidates-endpoint] a task has the place of its list and a doc the place of its location, joined with " › "', () => {
    expect(itemLocationOf(task(), CONTEXT)).toBe('Personal › Home › Renovation');
    expect(itemLocationOf(doc('Plan', { kind: 'list', id: LIST }), CONTEXT)).toBe('Personal › Home › Renovation');
    expect(itemLocationOf(doc('Plan', { kind: 'folder', id: FOLDER }), CONTEXT)).toBe('Personal › Home');
    expect(itemLocationOf(doc('Plan', { kind: 'space', id: SPACE }), CONTEXT)).toBe('Personal');
  });

  it('[web:mention-candidates-endpoint] the place is empty when the list or the location left the hierarchy', () => {
    expect(itemLocationOf(task(GONE_LIST), CONTEXT)).toBe('');
    expect(itemLocationOf(doc('Plan', { kind: 'list', id: GONE_LIST }), CONTEXT)).toBe('');
  });

  it('[web:mention-candidates-endpoint] an untitled doc reads "Untitled", and a task keeps its title', () => {
    expect(itemTitleOf(doc('  ', { kind: 'space', id: SPACE }))).toBe('Untitled');
    expect(itemTitleOf(task())).toBe('Paint the living room');
  });

  it('[web:mention-candidates-endpoint] the @ option has the kind, the ref, the title and the place', () => {
    expect(toMentionOption(doc('Plan', { kind: 'list', id: LIST }), CONTEXT)).toEqual({ kind: 'doc', ref: 'DOC-3', title: 'Plan', location: 'Personal › Home › Renovation' });
    expect(toMentionOption(task(), CONTEXT)).toEqual({ kind: 'task', ref: 'TASK-7', title: 'Paint the living room', location: 'Personal › Home › Renovation' });
  });

  it('[web:mention-candidates-endpoint] the picker target of a task brings its status through the list, and a doc brings none', () => {
    expect(toItemLinkTarget(doc('Plan', { kind: 'list', id: LIST }), CONTEXT)).toEqual({ kind: 'doc', ref: 'DOC-3', title: 'Plan', location: 'Personal › Home › Renovation' });
    const target = toItemLinkTarget(task(), CONTEXT);
    expect(target.status).toMatchObject({ id: TODO, name: 'To do', group: 'not-started' });
    expect(toItemLinkTarget(task(GONE_LIST), CONTEXT).status).toMatchObject({ id: TODO, group: 'not-started' });
  });
});
