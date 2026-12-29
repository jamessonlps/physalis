import { describe, expect, it } from 'vitest';
import { LCS_CELL_LIMIT } from './block-diff.ts';
import { planSessionRevert, type SessionRevertOperation } from './session-revert.ts';

const versioned = (operationId: string, before: readonly string[] | null, after: readonly string[]): SessionRevertOperation => ({ kind: 'versioned', operationId, before, after });

describe('[core:text-revert-plan] the revert of the text a session wrote, operation by operation', () => {
  it('[core:text-revert-plan] a passage the session deleted comes back', () => {
    const plan = planSessionRevert(['A', 'X', 'C'], [versioned('op-1', ['A', 'B', 'X', 'C'], ['A', 'X', 'C'])]);
    expect(plan.fingerprints).toEqual(['A', 'B', 'X', 'C']);
    expect(plan).toMatchObject({ restored: 1, kept: 0, skipped: 0, pending: 0 });
    expect(plan.steps).toEqual([
      { operation: versioned('op-1', ['A', 'B', 'X', 'C'], ['A', 'X', 'C']), hunks: [{ oldStart: 1, oldCount: 0, newStart: 1, newCount: 1 }], fingerprints: ['A', 'B', 'X', 'C'] },
    ]);
  });

  it('[core:text-revert-plan] a passage the session appended goes away', () => {
    const plan = planSessionRevert(['A', 'B', 'E'], [versioned('op-1', ['A', 'B'], ['A', 'B', 'E'])]);
    expect(plan.fingerprints).toEqual(['A', 'B']);
    expect(plan.restored).toBe(1);
    expect(plan.steps[0]?.hunks).toEqual([{ oldStart: 2, oldCount: 1, newStart: 2, newCount: 0 }]);
  });

  it('[core:text-revert-plan] a passage the session replaced goes back to the one from before', () => {
    const plan = planSessionRevert(['A', 'C2', 'D'], [versioned('op-1', ['A', 'C', 'D'], ['A', 'C2', 'D'])]);
    expect(plan.fingerprints).toEqual(['A', 'C', 'D']);
    expect(plan.steps[0]?.hunks).toEqual([{ oldStart: 1, oldCount: 1, newStart: 1, newCount: 1 }]);
  });

  it('[core:text-revert-plan] a block the person changed after the session stays and is counted', () => {
    const plan = planSessionRevert(['A', 'C3', 'D'], [versioned('op-1', ['A', 'C', 'D'], ['A', 'C2', 'D'])]);
    expect(plan.fingerprints).toEqual(['A', 'C3', 'D']);
    expect(plan).toMatchObject({ restored: 0, kept: 1, steps: [] });
  });

  it('[core:text-revert-plan] the person edited between two operations: both operations go back and her edit stays', () => {
    const first = versioned('op-1', ['A', 'B', 'X', 'C', 'Y', 'D'], ['A', 'B1', 'X', 'C', 'Y', 'D']);
    const second = versioned('op-2', ['A', 'B1', 'X', 'P', 'Y', 'D'], ['A', 'B1', 'X', 'P', 'Y', 'D1']);
    const plan = planSessionRevert(['A', 'B1', 'X', 'P', 'Y', 'D1'], [first, second]);
    expect(plan.fingerprints).toEqual(['A', 'B', 'X', 'P', 'Y', 'D']);
    expect(plan.steps.map((step) => step.operation.operationId)).toEqual(['op-2', 'op-1']);
    expect(plan.steps.map((step) => step.fingerprints)).toEqual([
      ['A', 'B1', 'X', 'P', 'Y', 'D'],
      ['A', 'B', 'X', 'P', 'Y', 'D'],
    ]);
  });

  it('[core:text-revert-plan] an append followed by an edit of the same block by the session: both go back, the last one first', () => {
    const append = versioned('op-1', ['A'], ['A', 'E']);
    const edit = versioned('op-2', ['A', 'E'], ['A', 'E2']);
    const plan = planSessionRevert(['A', 'E2'], [append, edit]);
    expect(plan.steps.map((step) => [step.operation.operationId, step.fingerprints])).toEqual([
      ['op-2', ['A', 'E']],
      ['op-1', ['A']],
    ]);
    expect(plan.restored).toBe(2);
  });

  it('[core:text-revert-plan] the person wrote after an append at the end: the append stays', () => {
    const plan = planSessionRevert(['A', 'E', 'P'], [versioned('op-1', ['A'], ['A', 'E'])]);
    expect(plan.fingerprints).toEqual(['A', 'E', 'P']);
    expect(plan).toMatchObject({ restored: 0, kept: 1 });
  });

  it('[core:text-revert-plan] passages anchored at the start, in the middle and at the end of the doc are found in a changed doc', () => {
    const operation = versioned('op-1', ['S', 'A', 'M', 'B', 'K', 'Y', 'F'], ['A', 'B', 'K', 'Y']);
    const plan = planSessionRevert(['A', 'B', 'K2', 'Y'], [operation]);
    expect(plan.fingerprints).toEqual(['S', 'A', 'M', 'B', 'K2', 'Y', 'F']);
    expect(plan.steps[0]?.hunks).toEqual([
      { oldStart: 0, oldCount: 0, newStart: 0, newCount: 1 },
      { oldStart: 1, oldCount: 0, newStart: 2, newCount: 1 },
      { oldStart: 4, oldCount: 0, newStart: 6, newCount: 1 },
    ]);
  });

  it('[core:text-revert-plan] repeated blocks with the working doc equal to the version of the operation: the positions hold', () => {
    const plan = planSessionRevert(['E', 'E', 'B'], [versioned('op-1', ['E', 'A', 'E', 'B'], ['E', 'E', 'B'])]);
    expect(plan.fingerprints).toEqual(['E', 'A', 'E', 'B']);
    expect(plan.restored).toBe(1);
  });

  it('[core:text-revert-plan] repeated blocks with a changed working doc: a passage that occurs twice stays', () => {
    const operation = versioned('op-1', ['E', 'A', 'E', 'B', 'E', 'E', 'C'], ['E', 'E', 'B', 'E', 'E', 'C']);
    const plan = planSessionRevert(['E', 'E', 'B', 'E', 'E', 'C2'], [operation]);
    expect(plan.fingerprints).toEqual(['E', 'E', 'B', 'E', 'E', 'C2']);
    expect(plan).toMatchObject({ restored: 0, kept: 1 });
  });

  it('[core:text-revert-plan] two passages of the same operation that overlap in the working doc both stay', () => {
    const operation = versioned('op-1', ['A', 'X0', 'B', 'M', 'A', 'X1', 'B'], ['A', 'X', 'B', 'M', 'A', 'X', 'B']);
    const plan = planSessionRevert(['A', 'X', 'B', 'M', 'A', 'X', 'B2'], [operation]);
    expect(plan.fingerprints).toEqual(['A', 'X', 'B', 'M', 'A', 'X', 'B2']);
    expect(plan).toMatchObject({ restored: 0, kept: 2, steps: [] });
  });

  it('[core:text-revert-plan] an operation with no version is skipped and counted', () => {
    const plan = planSessionRevert(['A', 'B'], [{ kind: 'skipped', operationId: 'op-1' }, versioned('op-2', ['A'], ['A', 'B'])]);
    expect(plan.fingerprints).toEqual(['A']);
    expect(plan).toMatchObject({ restored: 1, skipped: 1 });
  });

  it('[core:text-revert-plan] an operation with no version before it is skipped and counted, never reverted as an empty doc', () => {
    const plan = planSessionRevert(['A', 'B'], [versioned('op-1', null, ['A', 'B'])]);
    expect(plan.fingerprints).toEqual(['A', 'B']);
    expect(plan).toMatchObject({ restored: 0, kept: 0, skipped: 1, steps: [] });
  });

  it('[core:text-revert-plan] a pending operation is only counted', () => {
    const plan = planSessionRevert(['A', 'B'], [versioned('op-1', ['A'], ['A', 'B']), { kind: 'pending', operationId: 'op-2' }]);
    expect(plan).toMatchObject({ restored: 1, pending: 1, skipped: 0 });
    expect(plan.fingerprints).toEqual(['A']);
  });

  it('[core:text-revert-plan] above the LCS limit the middle of the operation is one passage: it goes back whole or stays whole', () => {
    const size = Math.ceil(Math.sqrt(LCS_CELL_LIMIT)) + 2;
    const before = ['A', ...Array.from({ length: size }, (_unused, index) => `o${String(index)}`), 'Z'];
    const after = ['A', ...Array.from({ length: size }, (_unused, index) => `n${String(index)}`), 'Z'];
    const operation = versioned('op-1', before, after);
    const back = planSessionRevert(after, [operation]);
    expect(back.restored).toBe(1);
    expect(back.fingerprints).toEqual(before);
    const changed = [...after];
    changed[size] = 'person';
    const kept = planSessionRevert(changed, [operation]);
    expect(kept).toMatchObject({ restored: 0, kept: 1 });
    expect(kept.fingerprints).toEqual(changed);
  });

  it('[core:text-revert-plan] the result is deterministic', () => {
    const operations = [versioned('op-1', ['A', 'B', 'C'], ['A', 'B2', 'C']), versioned('op-2', ['A', 'B2', 'C'], ['A', 'B2', 'C', 'D'])];
    expect(planSessionRevert(['A', 'B2', 'C', 'D'], operations)).toEqual(planSessionRevert(['A', 'B2', 'C', 'D'], operations));
  });

  it('[core:text-revert-plan] with no operation nothing changes', () => {
    expect(planSessionRevert(['A', 'B'], [])).toEqual({ steps: [], restored: 0, kept: 0, skipped: 0, pending: 0, fingerprints: ['A', 'B'] });
  });
});
