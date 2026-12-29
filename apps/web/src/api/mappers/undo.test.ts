import { it, expect, describe } from 'vitest';
import { UndoAgentSessionPreview } from '@physalis/contracts';

import { undoPhrase } from '../presenters/undo';
import { toUndoItems, toUndoOutcome, undoableCount } from './undo';

const SESSION = '00000000-0000-4000-8000-000000000301';

interface TaskCase {
  itemId: string;
  ref: string;
  title: string;
  effect: string;
  reason: string;
  detail: Record<string, unknown> | null;
}

function task(n: number, effect: string, reason: string): TaskCase {
  return {
    itemId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    ref: `TASK-${String(n)}`,
    title: `Task ${String(n)}`,
    effect,
    reason,
    detail: null,
  };
}

function preview(items: TaskCase[], alreadyUndone = 0, extra: { comments?: unknown[]; docs?: unknown[]; containers?: unknown[]; renames?: unknown[]; moves?: unknown[] } = {}) {
  return UndoAgentSessionPreview.parse({
    sessionId: SESSION,
    items,
    comments: extra.comments ?? [],
    docs: extra.docs ?? [],
    containers: extra.containers ?? [],
    renames: extra.renames ?? [],
    moves: extra.moves ?? [],
    alreadyUndone,
  });
}

const COMMENT = {
  commentId: '00000000-0000-4000-8000-000000000401',
  taskId: '00000000-0000-4000-8000-000000000001',
  taskRef: 'TASK-1',
  excerpt: 'I checked the script…',
  effect: 'delete',
  reason: 'comment_by_session',
};
const container = (kind: 'space' | 'folder' | 'list', n: number, effect: 'archive' | 'preserve') => ({
  kind,
  id: `00000000-0000-4000-8000-00000000050${String(n)}`,
  name: `Container ${String(n)}`,
  effect,
  reason: effect === 'archive' ? 'created_by_session' : 'container_not_empty',
});
const CLEANUP = {
  comments: [COMMENT],
  containers: [container('list', 1, 'archive'), container('folder', 2, 'archive'), container('space', 3, 'archive'), container('list', 4, 'preserve')],
};

const ALL_CASES = [
  task(1, 'archive', 'created_by_session'),
  task(2, 'restore', 'changed_by_session'),
  task(3, 'preserve', 'changed_after_session'),
  task(4, 'conflict', 'child_created_after'),
  task(5, 'conflict', 'child_kept'),
  task(6, 'conflict', 'dates_out_of_order'),
];

describe('undo import', () => {

  it('[web:adapt-undo] each effect reaches the screen with the API effect, the ref, the title and the API order', () => {
    const items = toUndoItems(preview(ALL_CASES));

    expect(items.map((item) => [item.ref, item.title, item.effect])).toEqual([
      ['TASK-1', 'Task 1', 'archive'],
      ['TASK-2', 'Task 2', 'restore'],
      ['TASK-3', 'Task 3', 'preserve'],
      ['TASK-4', 'Task 4', 'conflict'],
      ['TASK-5', 'Task 5', 'conflict'],
      ['TASK-6', 'Task 6', 'conflict'],
    ]);
  });

  it('[web:adapt-undo] each reason has its own sentence', () => {
    expect(toUndoItems(preview(ALL_CASES)).map((item) => item.detail)).toEqual([
      'Created in this period.',
      'The fields go back to their values from before the period.',
      'Changed after the period, so it stays as is.',
      'It has a subtask created outside the period, which would end up under an archived task.',
      "It has a subtask from the period that can't be archived either.",
      'Restoring would put the start after the due date.',
    ]);
    expect(undoPhrase('created_by_session')).toBe('Created in this period.');
  });

  it('[web:adapt-undo] the application result counts what was undone (archived and restored) and what stayed as it was (preserved and with conflict)', () => {
    const response = preview(ALL_CASES, 2);

    expect(toUndoOutcome(response)).toEqual({ changed: 2, kept: 4, docTextSoon: false });
    expect(toUndoOutcome(preview([]))).toEqual({ changed: 0, kept: 0, docTextSoon: false });
    expect(undoableCount(response)).toBe(2);
  });
});

describe('[web-api:undo-with-comments-and-containers] undo with comments and containers', () => {
  it('[web-api:undo-with-comments-and-containers] the items join tasks, comments and containers, each one with its type and sentence', () => {
    expect(toUndoItems(preview([task(2, 'restore', 'changed_by_session')], 0, CLEANUP))).toEqual([
      { kind: 'task', ref: 'TASK-2', title: 'Task 2', effect: 'restore', detail: 'The fields go back to their values from before the period.' },
      { kind: 'comment', ref: 'TASK-1', title: 'I checked the script…', effect: 'delete', detail: 'Written in this period: will be deleted.' },
      { kind: 'list', ref: CLEANUP.containers[0]?.id, title: 'Container 1', effect: 'archive', detail: 'Created in this period and empty after undoing.' },
      { kind: 'folder', ref: CLEANUP.containers[1]?.id, title: 'Container 2', effect: 'archive', detail: 'Created in this period and empty after undoing.' },
      { kind: 'space', ref: CLEANUP.containers[2]?.id, title: 'Container 3', effect: 'archive', detail: 'Created in this period and empty after undoing.' },
      { kind: 'list', ref: CLEANUP.containers[3]?.id, title: 'Container 4', effect: 'preserve', detail: "It still has content that undo doesn't archive, so it stays." },
    ]);
    expect(undoPhrase('comment_by_session')).toBe('Written in this period: will be deleted.');
    expect(undoPhrase('container_not_empty')).toBe("It still has content that undo doesn't archive, so it stays.");
  });

  it('[web-api:undo-with-comments-and-containers] the count adds archive, restore and delete; the result counts the kept ones', () => {
    const response = preview([task(2, 'restore', 'changed_by_session'), task(3, 'preserve', 'changed_after_session')], 0, CLEANUP);

    expect(undoableCount(response)).toBe(5);
    expect(toUndoOutcome(response)).toEqual({ changed: 5, kept: 2, docTextSoon: false });
    expect(undoableCount(preview([], 0, { comments: [COMMENT] }))).toBe(1);
  });
});

const doc = (n: number, effect: 'archive' | 'preserve') => ({
  docId: `00000000-0000-4000-8000-00000000060${String(n)}`,
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  effect,
  reason: effect === 'archive' ? 'created_by_session' : 'doc_text_kept',
});

describe('[web-api:undo-with-docs] undo with docs', () => {
  it('[web-api:undo-with-docs] the docs come after the comments and before the containers, with the ref DOC-n, the title and the two sentences', () => {
    const items = toUndoItems(preview([task(2, 'restore', 'changed_by_session')], 0, { ...CLEANUP, docs: [doc(1, 'archive'), doc(2, 'preserve')] }));

    expect(items.map((item) => [item.kind, item.ref])).toEqual([
      ['task', 'TASK-2'],
      ['comment', 'TASK-1'],
      ['doc', 'DOC-1'],
      ['doc', 'DOC-2'],
      ['list', CLEANUP.containers[0]?.id],
      ['folder', CLEANUP.containers[1]?.id],
      ['space', CLEANUP.containers[2]?.id],
      ['list', CLEANUP.containers[3]?.id],
    ]);
    expect(items.filter((item) => item.kind === 'doc')).toEqual([
      { kind: 'doc', ref: 'DOC-1', title: 'Doc 1', effect: 'archive', detail: 'Created in this period: will be archived, with its text.' },
      {
        kind: 'doc',
        ref: 'DOC-2',
        title: 'Doc 2',
        effect: 'preserve',
        detail: 'The text written in the period stays as is.',
      },
    ]);
    expect(undoPhrase('doc_text_kept')).toBe('The text written in the period stays as is.');
  });

  it('[web-api:undo-with-docs] the count adds the archived doc and not the kept one; the result counts the kept one', () => {
    const response = preview([], 0, { docs: [doc(1, 'archive'), doc(2, 'preserve'), doc(3, 'archive')] });

    expect(undoableCount(response)).toBe(2);
    expect(toUndoOutcome(response)).toEqual({ changed: 2, kept: 1, docTextSoon: false });
    expect(undoableCount(preview([], 0, { docs: [doc(2, 'preserve')] }))).toBe(0);
  });
});

describe('[web:undo-item-detail] the preview says what each row undoes', () => {
  const linked = (n: number, otherRef: string | null, relation: 'blocks' | 'blocked_by' | 'related') => ({
    ...task(n, 'restore', 'link_added_by_session'),
    detail: { kind: 'link', relation, otherRef },
  });

  it('[web:undo-item-detail] three links of the same task are three different rows, each with its sentence in the secondary line', () => {
    const items = toUndoItems(preview([linked(1, 'TASK-7', 'blocks'), linked(1, 'TASK-8', 'blocked_by'), linked(1, null, 'related')]));

    expect(items.map((item) => [item.ref, item.detail, item.note])).toEqual([
      ['TASK-1', 'The link created in the period will be removed.', 'Blocks TASK-7'],
      ['TASK-1', 'The link created in the period will be removed.', 'Blocked by TASK-8'],
      ['TASK-1', 'The link created in the period will be removed.', "Related to a task you can't see"],
    ]);
  });

  it('[web:undo-item-detail] the reminder and the rule bring the trigger and the rule from before; a created or changed task has no secondary line', () => {
    const items = toUndoItems(
      preview([
        { ...task(2, 'restore', 'reminder_added_by_session'), detail: { kind: 'reminder', trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' } } },
        { ...task(3, 'restore', 'recurrence_by_session'), detail: { kind: 'recurrence', before: null } },
        task(4, 'archive', 'created_by_session'),
      ]),
    );

    expect(items.map((item) => item.note)).toEqual(['Reminder: 1 day before the due date, at 9:00 AM', "The task didn't repeat before", undefined]);
    expect('note' in (items[2] ?? {})).toBe(false);
  });

  it('[web:undo-item-detail] the reminder that already passed (reminder_past) goes to a group of its own, and only it', () => {
    const items = toUndoItems(
      preview([
        { ...task(5, 'preserve', 'reminder_past'), detail: { kind: 'reminder', trigger: { kind: 'at', at: '2026-10-26T12:00:00.000Z' } } },
        task(6, 'preserve', 'changed_after_session'),
        task(7, 'restore', 'reminder_removed_by_session'),
      ]),
    );

    expect(items.map((item) => item.variant)).toEqual(['reminder-past', undefined, undefined]);
    expect(items[0]).toMatchObject({ effect: 'preserve', detail: "The time of the reminder removed in the period has passed, so it doesn't come back." });
  });

  it('[web:undo-item-detail] the renamed names come after the containers: the current name as the title, the name from before and the current one in the secondary line, and the doc carries its ref', () => {
    const rename = (kind: string, id: string, ref: string | null, effect: 'restore' | 'preserve', from: string, to: string) => ({
      kind,
      id,
      ref,
      effect,
      reason: effect === 'restore' ? 'renamed_by_session' : 'changed_after_session',
      detail: { kind: 'rename', from, to },
    });
    const items = toUndoItems(
      preview([], 0, {
        containers: [container('list', 1, 'archive')],
        renames: [
          rename('space', '00000000-0000-4000-8000-000000000701', null, 'restore', 'Home', 'New home'),
          rename('doc', '00000000-0000-4000-8000-000000000702', 'DOC-3', 'restore', 'Minutes', 'Final minutes'),
          rename('folder', '00000000-0000-4000-8000-000000000703', null, 'preserve', 'Construction', 'Renovations'),
        ],
      }),
    );

    expect(items.map((item) => [item.kind, item.variant, item.ref, item.title, item.effect, item.detail, item.note])).toEqual([
      ['list', undefined, container('list', 1, 'archive').id, 'Container 1', 'archive', 'Created in this period and empty after undoing.', undefined],
      ['space', 'rename', '00000000-0000-4000-8000-000000000701', 'New home', 'restore', 'The name goes back to what it was before the period.', 'Before: "Home". Now: "New home".'],
      ['doc', 'rename', 'DOC-3', 'Final minutes', 'restore', 'The name goes back to what it was before the period.', 'Before: "Minutes". Now: "Final minutes".'],
      ['folder', 'rename', '00000000-0000-4000-8000-000000000703', 'Renovations', 'preserve', 'The name changed after the period, so it stays as is.', 'Before: "Construction". Now: "Renovations".'],
    ]);
    expect(undoableCount(preview([], 0, { renames: [rename('space', '00000000-0000-4000-8000-000000000701', null, 'restore', 'A', 'B'), rename('doc', '00000000-0000-4000-8000-000000000702', 'DOC-3', 'preserve', 'C', 'D')] }))).toBe(1);
  });
});

describe('[web:agent-operation-rename] the undo effect on the renames', () => {
  const rename = (n: number, kind: string, effect: 'restore' | 'preserve') => ({
    kind,
    id: `00000000-0000-4000-8000-00000000080${String(n)}`,
    ref: kind === 'doc' ? `DOC-${String(n)}` : null,
    effect,
    reason: effect === 'restore' ? 'renamed_by_session' : 'changed_after_session',
    detail: { kind: 'rename', from: `Before ${String(n)}`, to: `Now ${String(n)}` },
  });

  it('[web:agent-operation-rename] the name that goes back counts as undone, what the person renamed afterwards stays as it was, and the result counts both', () => {
    const response = preview([task(1, 'archive', 'created_by_session')], 2, {
      renames: [rename(1, 'space', 'restore'), rename(2, 'list', 'restore'), rename(3, 'doc', 'restore'), rename(4, 'folder', 'preserve')],
    });

    expect(undoableCount(response)).toBe(4);
    expect(toUndoOutcome(response)).toEqual({ changed: 4, kept: 1, docTextSoon: false });
  });

  it('[web:agent-operation-rename] a session that only renamed and was already undone has nothing left to undo, but still shows what the person renamed afterwards', () => {
    expect(undoableCount(preview([], 3, { renames: [rename(4, 'folder', 'preserve')] }))).toBe(0);
    expect(toUndoItems(preview([], 3, { renames: [rename(4, 'folder', 'preserve')] }))).toHaveLength(1);
    expect(toUndoItems(preview([], 3))).toEqual([]);
  });

  it('[web:adapt-undo] maps doc attachment undo entries (restore/conflict with detail) without kind doc and preserves archive/preserve doc entries', () => {
    const items = toUndoItems(
      preview([], 0, {
        docs: [
          {
            docId: '00000000-0000-4000-8000-000000000901',
            ref: 'DOC-1',
            title: 'Created notes',
            effect: 'archive',
            reason: 'created_by_session',
          },
          {
            docId: '00000000-0000-4000-8000-000000000902',
            ref: 'DOC-2',
            title: 'Manual',
            effect: 'restore',
            reason: 'attachment_added_by_session',
            detail: { kind: 'attachment', name: 'attachment.pdf' },
          },
          {
            docId: '00000000-0000-4000-8000-000000000903',
            ref: 'DOC-3',
            title: 'Dead file',
            effect: 'conflict',
            reason: 'doc_gone',
            detail: { kind: 'attachment', name: 'removed.txt' },
          },
        ],
      }),
    );

    expect(items).toEqual([
      { kind: 'doc', ref: 'DOC-1', title: 'Created notes', effect: 'archive', detail: 'Created in this period: will be archived, with its text.' },
      { ref: 'DOC-2', title: 'Manual', effect: 'restore', detail: 'The attachment added in the period will be removed.', note: 'attachment.pdf' },
      { ref: 'DOC-3', title: 'Dead file', effect: 'conflict', detail: 'The doc was archived or is in Trash, so the attachment stays as is.', note: 'removed.txt' },
    ]);
  });
});
