import { DESCRIPTION_MAX_LENGTH, TITLE_MAX_LENGTH, type ValidationIssue } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { normalizeCreateTaskInput } from './create-task.ts';
import { parseIdempotencyKey } from '../../../shared/domain/index.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

const LIST = '019a0000-0000-7000-8000-000000001100';
const STATUS = '019a0000-0000-7000-8000-000000001101';
const PARENT = '019a0000-0000-7000-8000-000000009999';
const ACTOR = '019a0000-0000-7000-8000-000000001002';

function issuesOf(fn: () => unknown): ValidationIssue[] {
  try {
    fn();
  } catch (error) {
    if (error instanceof DomainFailure && error.error.kind === 'validation') return error.error.issues;
    throw error;
  }
  throw new Error('should have thrown a validation error');
}

describe('[core:input-normalization] normalization of create_task', () => {
  it('[core:input-normalization] trims the edge spaces of the title and fills the missing fields with null and an empty description', () => {
    expect(normalizeCreateTaskInput({ listId: LIST, title: '  \t Review contract \n ' })).toEqual({
      listId: LIST,
      title: 'Review contract',
      descriptionMd: '',
      statusId: null,
      parentTaskId: null,
      taskType: 'task',
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      source: null,
      tags: [],
    });
  });

  it('[core:input-normalization] absent and null give the same normalized request, and unknown fields are dropped', () => {
    const absent = normalizeCreateTaskInput({ listId: LIST, title: 'Plan ahead' });
    const nulls = normalizeCreateTaskInput({
      listId: LIST,
      title: 'Plan ahead',
      descriptionMd: null,
      statusId: null,
      parentTaskId: null,
      taskType: null,
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeActorId: null,
      estimateMinutes: null,
      source: null,
      tags: null,
      trace_id: 'abc',
      extra: true,
    });

    expect(nulls).toEqual(absent);
    expect(Object.keys(nulls)).not.toContain('trace_id');
  });

  it('[core:input-normalization] keeps every field given, with the title and description in NFC', () => {
    const decomposed = 'Café';
    const normalized = normalizeCreateTaskInput({
      listId: LIST,
      title: decomposed,
      descriptionMd: `## ${decomposed}\n\nText`,
      statusId: STATUS,
      parentTaskId: PARENT,
      taskType: 'research',
      priority: 'high',
      startDate: '2026-11-01',
      dueDate: '2026-11-01',
      assigneeActorId: ACTOR,
      estimateMinutes: 90,
    });

    expect(normalized).toEqual({
      listId: LIST,
      title: 'Café',
      descriptionMd: '## Café\n\nText',
      statusId: STATUS,
      parentTaskId: PARENT,
      taskType: 'research',
      priority: 'high',
      startDate: '2026-11-01',
      dueDate: '2026-11-01',
      assigneeActorId: ACTOR,
      estimateMinutes: 90,
      source: null,
      tags: [],
    });
    expect(normalized.title).not.toBe(decomposed);
  });

  it('[core:task-locator-in-writes] the parent is its locator: the id as it came, or the ref (the agent\'s request); the hash of a request with the id is the one from before', () => {
    expect(normalizeCreateTaskInput({ listId: LIST, title: 'x', parentTaskId: 'TASK-12' }).parentTaskId).toBe('TASK-12');
    expect(normalizeCreateTaskInput({ listId: LIST, title: 'x', parentTaskId: PARENT }).parentTaskId).toBe(PARENT);
    expect(normalizeCreateTaskInput({ listId: LIST, title: 'x', parentTaskId: null }).parentTaskId).toBeNull();
    expect(normalizeCreateTaskInput({ listId: LIST, title: 'x' }).parentTaskId).toBeNull();
    for (const parentTaskId of ['TASK-0', 'task-12', 'DOC-1']) {
      expect(() => normalizeCreateTaskInput({ listId: LIST, title: 'x', parentTaskId })).toThrow(DomainFailure);
    }
  });

  it('[core:input-normalization] a title of 1 to 500 characters after trimming the spaces', () => {
    expect(normalizeCreateTaskInput({ listId: LIST, title: 'x'.repeat(TITLE_MAX_LENGTH) }).title).toHaveLength(TITLE_MAX_LENGTH);
    expect(normalizeCreateTaskInput({ listId: LIST, title: ' a ' }).title).toBe('a');
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: '   ' }))).toEqual([{ path: ['title'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: '' }))).toEqual([{ path: ['title'], code: 'too_small' }]);
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 'x'.repeat(TITLE_MAX_LENGTH + 1) }))).toEqual([
      { path: ['title'], code: 'too_big' },
    ]);
  });

  it('[core:input-normalization] refuses a title that goes over 500 characters only after NFC', () => {
    const title = 'क़'.repeat(TITLE_MAX_LENGTH);

    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title }))).toEqual([{ path: ['title'], code: 'too_big' }]);
  });

  it('[core:input-normalization] description is limited and has no NUL character, which Postgres does not store', () => {
    expect(normalizeCreateTaskInput({ listId: LIST, title: 't', descriptionMd: 'd'.repeat(DESCRIPTION_MAX_LENGTH) }).descriptionMd).toHaveLength(
      DESCRIPTION_MAX_LENGTH,
    );
    expect(
      issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', descriptionMd: 'd'.repeat(DESCRIPTION_MAX_LENGTH + 1) })),
    ).toEqual([{ path: ['descriptionMd'], code: 'too_big' }]);
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 'a\u0000b', descriptionMd: 'c\u0000' }))).toEqual([
      { path: ['title'], code: 'invalid_character' },
      { path: ['descriptionMd'], code: 'invalid_character' },
    ]);
  });

  it('[core:description-nfc-in-create] a description that only goes over the limit after NFC is too_big on descriptionMd', () => {
    const grows = '\u0958';
    expect(grows.normalize('NFC')).toHaveLength(2);

    expect(
      issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', descriptionMd: grows.repeat(DESCRIPTION_MAX_LENGTH / 2 + 1) })),
    ).toEqual([{ path: ['descriptionMd'], code: 'too_big' }]);
    expect(
      normalizeCreateTaskInput({ listId: LIST, title: 't', descriptionMd: grows.repeat(DESCRIPTION_MAX_LENGTH / 2) }).descriptionMd,
    ).toHaveLength(DESCRIPTION_MAX_LENGTH);
  });

  it('[core:input-normalization] a start cannot be after the due date; without one of the two there is no rule', () => {
    expect(
      issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', startDate: '2026-11-02', dueDate: '2026-11-01' })),
    ).toEqual([{ path: ['startDate'], code: 'start_after_due' }]);
    expect(normalizeCreateTaskInput({ listId: LIST, title: 't', startDate: '2026-11-02' }).startDate).toBe('2026-11-02');
    expect(normalizeCreateTaskInput({ listId: LIST, title: 't', dueDate: '2026-11-01' }).dueDate).toBe('2026-11-01');
  });

  it('[core:input-normalization] nonexistent dates, year zero, invalid IDs, priority and estimate outside the contract are refused', () => {
    expect(
      issuesOf(() =>
        normalizeCreateTaskInput({
          listId: 'list-1',
          title: 't',
          statusId: 'x',
          taskType: 'epico',
          priority: 'very high',
          startDate: '2026-02-29',
          dueDate: '0000-01-01',
          estimateMinutes: -1,
        }),
      ),
    ).toEqual([
      { path: ['listId'], code: 'invalid_format' },
      { path: ['statusId'], code: 'invalid_format' },
      { path: ['taskType'], code: 'invalid_value' },
      { path: ['priority'], code: 'invalid_value' },
      { path: ['startDate'], code: 'invalid_format' },
      { path: ['dueDate'], code: 'custom' },
      { path: ['estimateMinutes'], code: 'too_small' },
    ]);
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', estimateMinutes: 1.5 }))).toEqual([
      { path: ['estimateMinutes'], code: 'invalid_type' },
    ]);
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', estimateMinutes: 2 ** 31 }))).toEqual([
      { path: ['estimateMinutes'], code: 'too_big' },
    ]);
    expect(issuesOf(() => normalizeCreateTaskInput(null))).toEqual([{ path: [], code: 'invalid_type' }]);
  });

  it('[core:input-normalization] [contracts:type-and-priority] a missing or null type becomes task in normalization, and each type of the contract is kept', () => {
    expect(normalizeCreateTaskInput({ listId: LIST, title: 't' }).taskType).toBe('task');
    expect(normalizeCreateTaskInput({ listId: LIST, title: 't', taskType: null }).taskType).toBe('task');
    for (const taskType of ['task', 'bug', 'improvement', 'research', 'milestone'] as const) {
      expect(normalizeCreateTaskInput({ listId: LIST, title: 't', taskType }).taskType).toBe(taskType);
    }
  });

  it('[core:input-normalization] the old priority low is refused and the three current ones are kept', () => {
    expect(issuesOf(() => normalizeCreateTaskInput({ listId: LIST, title: 't', priority: 'low' }))).toEqual([
      { path: ['priority'], code: 'invalid_value' },
    ]);
    for (const priority of ['urgent', 'high', 'normal'] as const) {
      expect(normalizeCreateTaskInput({ listId: LIST, title: 't', priority }).priority).toBe(priority);
    }
  });

  it('[core:input-normalization] the idempotency key is visible ASCII text of 1 to 200 characters', () => {
    expect(parseIdempotencyKey('request-2026-11-06:01')).toBe('request-2026-11-06:01');
    expect(parseIdempotencyKey('k'.repeat(200))).toHaveLength(200);
    for (const key of ['', 'k'.repeat(201), 'with space', 'façade', 'nul\u0000']) {
      expect(issuesOf(() => parseIdempotencyKey(key))[0]?.path).toEqual(['idempotencyKey']);
    }
  });
});
