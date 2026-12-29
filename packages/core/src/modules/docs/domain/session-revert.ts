import { docContentHash, locateRestoreHunk, planAllRestoreHunks, type BlockDiffHunk } from './block-diff.ts';

export type SessionRevertOperation =
  | { readonly kind: 'versioned'; readonly operationId: string; readonly before: readonly string[] | null; readonly after: readonly string[] }
  | { readonly kind: 'pending'; readonly operationId: string }
  | { readonly kind: 'skipped'; readonly operationId: string };

export type VersionedRevertOperation = Extract<SessionRevertOperation, { readonly kind: 'versioned' }>;

export interface SessionRevertStep<Operation extends VersionedRevertOperation = VersionedRevertOperation> {
  readonly operation: Operation;
  readonly hunks: readonly BlockDiffHunk[];
  readonly fingerprints: readonly string[];
}

export interface SessionRevertPlan<Operation extends VersionedRevertOperation = VersionedRevertOperation> {
  readonly steps: readonly SessionRevertStep<Operation>[];
  readonly restored: number;
  readonly kept: number;
  readonly skipped: number;
  readonly pending: number;
  readonly fingerprints: readonly string[];
}

function isVersioned<Operation extends SessionRevertOperation>(operation: Operation): operation is Extract<Operation, { readonly kind: 'versioned' }> {
  return operation.kind === 'versioned';
}

function overlaps(previous: BlockDiffHunk, current: BlockDiffHunk): boolean {
  return previous.oldStart + previous.oldCount > current.oldStart || previous.oldStart === current.oldStart;
}

function applyStep(working: readonly string[], before: readonly string[], hunks: readonly BlockDiffHunk[]): string[] {
  const next: string[] = [];
  let cursor = 0;
  for (const hunk of hunks) {
    next.push(...working.slice(cursor, hunk.oldStart), ...before.slice(hunk.newStart, hunk.newStart + hunk.newCount));
    cursor = hunk.oldStart + hunk.oldCount;
  }
  next.push(...working.slice(cursor));
  return next;
}

function revertOperation(working: readonly string[], before: readonly string[], after: readonly string[]): { hunks: BlockDiffHunk[]; kept: number } {
  const passages = planAllRestoreHunks(before, after);
  const same = docContentHash(working) === docContentHash(after);
  const located: BlockDiffHunk[] = [];
  let kept = 0;
  for (const passage of passages) {
    const found = locateRestoreHunk(working, passage, same);
    if (found === null) kept += 1;
    else located.push(found);
  }
  located.sort((left, right) => left.oldStart - right.oldStart);
  const clash = new Set<number>();
  located.forEach((current, index) => {
    const previous = located[index - 1];
    if (previous !== undefined && overlaps(previous, current)) {
      clash.add(index - 1);
      clash.add(index);
    }
  });
  return { hunks: located.filter((_hunk, index) => !clash.has(index)), kept: kept + clash.size };
}

export function planSessionRevert<Operation extends SessionRevertOperation>(
  working: readonly string[],
  operations: readonly Operation[],
): SessionRevertPlan<Extract<Operation, { readonly kind: 'versioned' }>> {
  const steps: SessionRevertStep<Extract<Operation, { readonly kind: 'versioned' }>>[] = [];
  let current: readonly string[] = working;
  let restored = 0;
  let kept = 0;
  let skipped = 0;
  let pending = 0;
  for (const operation of [...operations].reverse()) {
    if (operation.kind === 'pending') {
      pending += 1;
      continue;
    }
    if (!isVersioned(operation) || operation.before === null) {
      skipped += 1;
      continue;
    }
    const before = operation.before;
    const step = revertOperation(current, before, operation.after);
    kept += step.kept;
    if (step.hunks.length === 0) continue;
    restored += step.hunks.length;
    current = applyStep(current, before, step.hunks);
    steps.push({ operation, hunks: step.hunks, fingerprints: current });
  }
  return { steps, restored, kept, skipped, pending, fingerprints: current };
}
