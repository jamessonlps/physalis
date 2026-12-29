import { it, expect, describe } from 'vitest';
import { ListSessionWritesOutput, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from '../mappers/actors';
import { hierarchyIndex } from '../mappers/hierarchy';
import { toSessionChange, toSessionChanges } from '../mappers/session-writes';
import { changePhrase, type SessionWritesContext } from './session-writes';

const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST_IN_FOLDER = '00000000-0000-4000-8000-0000000000c1';
const LIST_IN_SPACE = '00000000-0000-4000-8000-0000000000c2';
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

  it('[web:session-writes] the description appears only as "description", without the text, and a change the workspace no longer knows does not invent a name', () => {
    const context: SessionWritesContext = { ...CONTEXT, index: new Map() };
    const description = only(write('update_task', { kind: 'task', ref: 'TASK-1', name: 'x', listId: LIST_IN_FOLDER }, [{ field: 'descriptionMd', from: 'a', to: 'b' }]));
    const status = only(write('update_task', { kind: 'task', ref: 'TASK-1', name: 'x', listId: LIST_IN_FOLDER }, [{ field: 'statusId', from: TODO, to: DOING }]), context);
    const noList = only(write('update_task', { kind: 'task', ref: 'TASK-1', name: 'x' }, [{ field: 'statusId', from: TODO, to: DOING }]));

    expect(description.detail).toBe('description');
    expect(status.detail).toBe('status from removed status to removed status');
    expect(noList.detail).toBe('status from removed status to removed status');
  });

  it('[web:session-writes] a change without field-by-field changes has no sentence', () => {
    const item = page([write('update_task', { kind: 'task', ref: 'TASK-1', name: 'x' })]).items[0] ?? fail();

    expect(changePhrase(item, CONTEXT)).toBeNull();
    expect(toSessionChange(item, CONTEXT).detail).toBeNull();
  });

  it('[web:session-writes] attachment and edit_doc writes show their pt-BR action and phrase', () => {
    const added = only(write('add_attachment', { kind: 'task', ref: 'TASK-1', name: 'x' }));
    const removed = only(write('remove_attachment', { kind: 'task', ref: 'TASK-1', name: 'x' }));
    const docEdited = only(write('edit_doc', { kind: 'doc', ref: 'DOC-3', name: 'Notes' }));

    expect(added).toMatchObject({ action: 'updated', detail: 'attachment added' });
    expect(removed).toMatchObject({ action: 'updated', detail: 'attachment removed' });
    expect(docEdited).toMatchObject({ action: 'updated', detail: 'text edited' });
  });
});

function fail(): never {
  throw new Error('invalid test write');
}
