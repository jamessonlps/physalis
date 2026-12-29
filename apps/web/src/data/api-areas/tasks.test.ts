import { TaskOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { ApiError } from '../../api/core/errors';
import { toMoveResult, toMutationResult } from './tasks';

const TASK = TaskOutput.parse({
  id: '00000000-0000-4000-8000-000000000101',
  workspaceId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  ref: 'TASK-7',
  title: 'Pay the electricity bill',
  descriptionMd: '',
  listId: '00000000-0000-4000-8000-0000000000c1',
  parentTaskId: null,
  statusId: '00000000-0000-4000-8000-0000000000d3',
  taskType: 'task',
  priority: null,
  startDate: null,
  dueDate: '2026-11-20',
  assigneeActorId: null,
  estimateMinutes: null,
  position: 'a1',
  revision: 6,
  authorActorId: '00000000-0000-4000-8000-0000000000f1',
  updatedByActorId: '00000000-0000-4000-8000-0000000000f1',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-08T14:00:00.000Z',
  archivedAt: null,
});

describe('[web-api:occurrence-on-close] the spawnedRef reaches the result the screens handle', () => {
  it('[web-api:occurrence-on-close] the PATCH and the reorder carry the spawnedRef to the MutationResult; without it, nothing changes', () => {
    expect(toMutationResult({ kind: 'saved', task: TASK, spawnedRef: 'TASK-9' })).toEqual({ ok: true, revision: 6, spawnedRef: 'TASK-9' });
    expect(toMutationResult({ kind: 'saved', task: TASK, spawnedRef: null })).toEqual({ ok: true, revision: 6 });
    expect(toMoveResult({ kind: 'moved', revision: 4, spawnedRef: 'TASK-9' })).toEqual({ ok: true, revision: 4, spawnedRef: 'TASK-9' });
    expect(toMoveResult({ kind: 'moved', revision: 4, spawnedRef: null })).toEqual({ ok: true, revision: 4 });
  });

  it('the rule’s failure after the PATCH comes back with the part and the written revision', () => {
    const error = new ApiError({ kind: 'unavailable', status: 503, traceId: null });
    expect(toMutationResult({ kind: 'recurrence-failed', task: TASK, error })).toMatchObject({ ok: false, failedPart: 'recurrence', savedRevision: 6 });
    expect(toMutationResult({ kind: 'recurrence-failed', task: null, error })).not.toHaveProperty('savedRevision');
  });
});
