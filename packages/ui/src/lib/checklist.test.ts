import { describe, expect, it } from 'vitest';

import { applyChecklistEdit } from './checklist';
import type { TaskChecklist } from '#lib/domain';

const base: TaskChecklist = {
  id: 'c1',
  title: 'Plan',
  items: [
    { id: 'i1', text: 'Reproduce', done: true },
    { id: 'i2', text: 'Fix', done: false },
  ],
};

describe('applyChecklistEdit', () => {
  it('checks, renames and deletes items', () => {
    const marked = applyChecklistEdit(base, { kind: 'toggle-item', itemId: 'i2', done: true }, () => 'x');
    expect(marked?.items.map((item) => item.done)).toEqual([true, true]);
    const renamed = applyChecklistEdit(base, { kind: 'rename-item', itemId: 'i1', text: 'Reproduce the slowness' }, () => 'x');
    expect(renamed?.items[0]?.text).toBe('Reproduce the slowness');
    const removed = applyChecklistEdit(base, { kind: 'delete-item', itemId: 'i1' }, () => 'x');
    expect(removed?.items.map((item) => item.id)).toEqual(['i2']);
  });

  it('appends at the end and reorders', () => {
    const added = applyChecklistEdit(base, { kind: 'add-item', text: 'Validate' }, () => 'i3');
    expect(added?.items.map((item) => item.id)).toEqual(['i1', 'i2', 'i3']);
    const moved = applyChecklistEdit(base, { kind: 'reorder-items', itemIds: ['i2', 'i1'] }, () => 'x');
    expect(moved?.items.map((item) => item.id)).toEqual(['i2', 'i1']);
  });

  it('returns null when the checklist is deleted', () => {
    expect(applyChecklistEdit(base, { kind: 'delete' }, () => 'x')).toBeNull();
  });
});
