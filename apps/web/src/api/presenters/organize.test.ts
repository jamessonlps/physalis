import { it, expect, describe } from 'vitest';

import { moveRefusalText, undoMoveText } from './organize';

const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('[web-api:move-refusals] the texts of move and of undo', () => {
  it('[web-api:move-refusals] each refusal to move has its own text, including the conflict; failed has no text of its own', () => {
    expect(moveRefusalText({ ok: false, reason: 'not-found' })).toBe('The destination list or the task no longer exists.');
    expect(moveRefusalText({ ok: false, reason: 'same-list' })).toBe('The task is already in this list.');
    expect(moveRefusalText({ ok: false, reason: 'mapping' })).toBe('The destination has no status for every group of the tasks. Choose one for each row.');
    expect(moveRefusalText({ ok: false, reason: 'conflict' })).toBe('One of the tasks changed while you were choosing the destination. Open the task again and try moving it.');
    expect(moveRefusalText({ ok: false, reason: 'failed', traceId: TRACE })).toBeNull();
  });

  it('[web-api:move-refusals] undo with everything back says only "Move undone"', () => {
    expect(undoMoveText({ restored: [id(101), id(102)], kept: [] })).toEqual({ title: 'Move undone', description: null });
  });

  it('[web-api:move-refusals] undo with part kept says how many came back and why the others stayed', () => {
    const why = 'The others changed after the move and stayed where they are.';

    expect(undoMoveText({ restored: [id(101)], kept: [id(102), id(103)] })).toEqual({ title: '1 of 3 tasks came back', description: why });
    expect(undoMoveText({ restored: [], kept: [id(101), id(102)] })).toEqual({ title: '0 of 2 tasks came back', description: why });
    expect(undoMoveText({ restored: [], kept: [id(101)] })).toEqual({ title: '0 of 1 task came back', description: why });
  });
});
