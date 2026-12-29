import type { Recurrence } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  normalizeAgentAddReminderInput,
  normalizeAgentLinkDocInput,
  normalizeAgentLinkTasksInput,
  normalizeAgentRemoveReminderInput,
  normalizeAgentSetTaskRecurrenceInput,
  normalizeAgentUnlinkDocInput,
  normalizeAgentUnlinkTasksInput,
} from './agent-task-writes.ts';
import {
  attachmentPairKey,
  docLinkItemIds,
  linkMayComeBack,
  linksToRecreate,
  linksToRemove,
  planTaskWritesUndo,
  recreatedEnds,
  recurrenceTaskIds,
  taskWriteTaskIds,
  touchedAttachmentFiles,
  touchedDocIds,
  touchedLinkIds,
  touchedReminderIds,
  type TaskWriteActivity,
  type TaskWritesState,
} from './undo-task-writes.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const A = uuid(1);
const B = uuid(2);
const C = uuid(3);
const L1 = uuid(11);
const L2 = uuid(12);
const L3 = uuid(13);
const L4 = uuid(14);
const R1 = uuid(21);
const R2 = uuid(22);

let next = 100;
const activity = (operation: string, itemId: string, before: unknown, after: unknown): TaskWriteActivity => ({ id: uuid((next += 1)), operation, itemId, before, after });
const linkWrite = (operation: 'add_link' | 'remove_link', linkId: string, from: string, to: string, relation: 'blocks' | 'related' = 'blocks') => {
  const payload = { linkId, relation, ref: 'TASK-1' };
  const [before, after] = operation === 'add_link' ? [null, payload] : [payload, null];
  return [activity(operation, from, before, after), activity(operation, to, before, after)];
};
const daily: Recurrence = { rule: { kind: 'daily' }, from: 'due' };
const monthly: Recurrence = { rule: { kind: 'monthly' }, from: 'due' };

const state = (overrides: Partial<TaskWritesState> = {}): TaskWritesState => ({
  tasks: new Map([A, B, C].map((id) => [id, { gone: false }])),
  links: new Set(),
  refusals: new Map(),
  recurrences: new Map(),
  reminders: new Map(),
  attachments: new Map(),
  compensated: new Set(),
  settled: new Set(),
  ...overrides,
});
const rows = (activities: readonly TaskWriteActivity[], current: TaskWritesState) =>
  planTaskWritesUndo(activities, current).items.map((item) => [item.taskId, item.effect, item.reason, item.action?.kind ?? null]);

describe('the session undo of the task writes (pure rule)', () => {
  it('the link groups: what to remove, what to recreate, the ids and the stored ends', () => {
    const activities = [
      ...linkWrite('add_link', L1, A, B),
      ...linkWrite('remove_link', L2, A, C, 'related'),
      ...linkWrite('add_link', L3, B, C),
      ...linkWrite('remove_link', L3, C, B),
      activity('remove_link', B, { linkId: L4, relation: 'blocks', ref: 'TASK-1' }, null),
      activity('set_recurrence', A, null, daily),
    ];
    expect(touchedLinkIds(activities)).toEqual([L1, L2, L3, L4]);
    expect(linksToRemove(activities, new Set([L1, L3]), new Set())).toEqual([L1]);
    expect(linksToRemove(activities, new Set(), new Set())).toEqual([]);
    expect(linksToRemove(activities, new Set([L1]), new Set([A]))).toEqual([]);
    expect(linksToRemove(activities, new Set([L1]), new Set([B]))).toEqual([]);
    expect(linksToRecreate(activities)).toEqual([{ linkId: L2, taskId: A, otherId: C, otherKind: 'task', relation: 'related' }]);
    expect(recreatedEnds({ taskId: A, otherId: C, relation: 'blocked_by' })).toMatchObject({ fromItemId: C, toItemId: A });
    expect(taskWriteTaskIds(activities)).toEqual([A, B, C]);
    expect(recurrenceTaskIds(activities)).toEqual([A]);
  });

  it('a removed link may come back only with both tasks active and none archived with the session', () => {
    const current = state();
    expect(linkMayComeBack({ taskId: A, otherId: B, otherKind: 'task' }, current)).toBe(true);
    expect(linkMayComeBack({ taskId: A, otherId: B, otherKind: 'task' }, state({ tasks: new Map([[A, { gone: false }], [B, { gone: true }]]) }))).toBe(false);
    expect(linkMayComeBack({ taskId: A, otherId: C, otherKind: 'task' }, state({ tasks: new Map([[C, { gone: false }]]) }))).toBe(false);
    expect(linkMayComeBack({ taskId: A, otherId: B, otherKind: 'task' }, state({ settled: new Set([A]) }))).toBe(false);
    expect(linkMayComeBack({ taskId: A, otherId: B, otherKind: 'task' }, state({ settled: new Set([B]) }))).toBe(false);
  });

  it('a task the session created and the undo archives (settled) has no link, rule or reminder row, not even counted as undone', () => {
    const reminder = activity('add_reminder', A, null, { kind: 'at', at: '2099-01-01T00:00:00Z', reminderId: R1 });
    const writes = [
      ...linkWrite('add_link', L1, A, B),
      ...linkWrite('add_link', L2, C, A),
      activity('remove_link', A, { linkId: L3, relation: 'blocks', ref: 'TASK-1' }, null),
      activity('set_recurrence', A, null, daily),
      reminder,
    ];
    const current = state({ settled: new Set([A]), links: new Set([L1, L2]), reminders: new Map([[R1, { removed: false, due: false }]]) });
    expect(planTaskWritesUndo(writes, current)).toEqual({ items: [], alreadyUndone: 0 });
    expect(planTaskWritesUndo(writes, { ...current, compensated: new Set([reminder.id]) })).toEqual({ items: [], alreadyUndone: 0 });
    expect(planTaskWritesUndo(writes, { ...current, settled: new Set() }).items).toHaveLength(5);
  });

  it('[core:undo-detail-domain] each row says what it is about: the link (relation seen from the task and the other task), the reminder and the rule from before the session', () => {
    const subjects = (activities: readonly TaskWriteActivity[], current: TaskWritesState) => planTaskWritesUndo(activities, current).items.map((item) => item.subject);
    expect(subjects([...linkWrite('add_link', L1, A, B), ...linkWrite('remove_link', L2, A, C, 'related')], state({ links: new Set([L1]) }))).toEqual([
      { kind: 'link', relation: 'blocks', otherId: B, otherKind: 'task' },
      { kind: 'link', relation: 'related', otherId: C, otherKind: 'task' },
    ]);
    expect(subjects([activity('remove_link', A, { linkId: L4, relation: 'blocks', ref: 'TASK-1' }, null)], state())).toEqual([{ kind: 'link', relation: 'blocks', otherId: null, otherKind: 'task' }]);
    expect(subjects([activity('set_recurrence', A, null, daily), activity('set_recurrence', A, daily, monthly)], state({ recurrences: new Map([[A, monthly]]) }))).toEqual([{ kind: 'recurrence', before: null }]);
    expect(subjects([activity('set_recurrence', A, monthly, daily)], state({ recurrences: new Map([[A, monthly]]) }))).toEqual([{ kind: 'recurrence', before: monthly }]);
    const at = { kind: 'at', at: '2099-01-01T00:00:00Z' };
    expect(
      subjects(
        [activity('add_reminder', A, null, { ...at, reminderId: R1 }), activity('remove_reminder', B, { ...at, reminderId: R2 }, null)],
        state({ reminders: new Map([[R1, { removed: false, due: false }], [R2, { removed: true, due: true }]]) }),
      ),
    ).toEqual([
      { kind: 'reminder', reminderId: R1 },
      { kind: 'reminder', reminderId: R2 },
    ]);
  });

  it('the reminders and the rules the session touched, without repetition', () => {
    const activities = [
      activity('add_reminder', A, null, { kind: 'at', at: '2099-01-01T00:00:00Z', reminderId: R1 }),
      activity('remove_reminder', A, { kind: 'at', at: '2099-01-01T00:00:00Z', reminderId: R1 }, null),
      activity('remove_reminder', B, { kind: 'at', at: '2099-01-01T00:00:00Z', reminderId: R2 }, null),
      activity('set_recurrence', B, null, daily),
      activity('set_recurrence', B, daily, null),
    ];
    expect(touchedReminderIds(activities)).toEqual([R1, R2]);
    expect(recurrenceTaskIds(activities)).toEqual([B]);
  });

  it('links: the created one still there goes, the removed one comes back, and each reason when it cannot', () => {
    const created = linkWrite('add_link', L1, A, B);
    const removed = linkWrite('remove_link', L2, A, C);
    expect(rows([...created, ...removed], state({ links: new Set([L1]) }))).toEqual([
      [A, 'restore', 'link_added_by_session', 'remove_link'],
      [A, 'restore', 'link_removed_by_session', 'recreate_link'],
    ]);
    expect(rows([...created, ...removed], state({ refusals: new Map([[L2, 'already_linked']]) }))).toEqual([]);
    expect(rows(removed, state({ refusals: new Map([[L2, 'would_cycle']]) }))).toEqual([[A, 'conflict', 'would_cycle', null]]);
    expect(rows(removed, state({ refusals: new Map([[L2, null]]) }))).toEqual([[A, 'restore', 'link_removed_by_session', 'recreate_link']]);
    for (const tasks of [new Map([[A, { gone: true }], [C, { gone: false }]]), new Map([[A, { gone: false }], [C, { gone: true }]]), new Map([[A, { gone: false }]])]) {
      expect(rows(removed, state({ tasks }))).toEqual([[A, 'conflict', 'task_gone', null]]);
    }
    expect(rows([removed[0] ?? activity('noop', A, null, null)], state())).toEqual([[A, 'conflict', 'task_gone', null]]);
    expect(rows([...created, ...linkWrite('remove_link', L1, B, A)], state())).toEqual([]);
  });

  it('a group whose activity already has a compensation only counts as already undone', () => {
    const created = linkWrite('add_link', L1, A, B);
    const rule = activity('set_recurrence', A, null, daily);
    const reminder = activity('add_reminder', A, null, { kind: 'at', at: '2099-01-01T00:00:00Z', reminderId: R1 });
    const compensated = new Set([created[0]?.id ?? '', rule.id, reminder.id]);
    const plan = planTaskWritesUndo([...created, rule, reminder], state({ compensated, links: new Set([L1]), reminders: new Map([[R1, { removed: false, due: false }]]) }));
    expect(plan).toEqual({ items: [], alreadyUndone: 3 });
  });

  it('rules: back to the one from before the first change, unless it changed later or the task is gone; the same rule at the end is nothing', () => {
    const changes = [activity('set_recurrence', A, daily, monthly), activity('set_recurrence', A, monthly, null)];
    const plan = planTaskWritesUndo(changes, state({ recurrences: new Map([[A, null]]) }));
    expect(plan.items.map((item) => [item.effect, item.reason, item.action, item.compensatedActivityId])).toEqual([
      ['restore', 'recurrence_by_session', { kind: 'set_recurrence', taskId: A, recurrence: daily }, changes[1]?.id],
    ]);
    expect(rows(changes, state({ recurrences: new Map([[A, monthly]]) }))).toEqual([[A, 'preserve', 'changed_after_session', null]]);
    expect(rows(changes, state())).toEqual([[A, 'restore', 'recurrence_by_session', 'set_recurrence']]);
    expect(rows([activity('set_recurrence', A, null, daily)], state())).toEqual([[A, 'preserve', 'changed_after_session', null]]);
    expect(rows(changes, state({ tasks: new Map([[A, { gone: true }]]) }))).toEqual([[A, 'conflict', 'task_gone', null]]);
    expect(rows([activity('set_recurrence', A, daily, monthly), activity('set_recurrence', A, monthly, daily)], state())).toEqual([]);
  });

  it('reminders: the scheduled one goes, the removed one comes back unless already due or its task is gone', () => {
    const payload = (reminderId: string) => ({ kind: 'at', at: '2099-01-01T00:00:00Z', reminderId });
    const added = activity('add_reminder', A, null, payload(R1));
    const removed = activity('remove_reminder', B, payload(R2), null);
    const reminders = (r1: { removed: boolean; due: boolean }, r2: { removed: boolean; due: boolean }) => new Map([[R1, r1], [R2, r2]]);
    expect(rows([added, removed], state({ reminders: reminders({ removed: false, due: false }, { removed: true, due: false }) }))).toEqual([
      [A, 'restore', 'reminder_added_by_session', 'remove_reminder'],
      [B, 'restore', 'reminder_removed_by_session', 'restore_reminder'],
    ]);
    expect(rows([added, removed], state({ reminders: reminders({ removed: true, due: false }, { removed: false, due: false }) }))).toEqual([]);
    expect(rows([removed], state({ reminders: reminders({ removed: false, due: false }, { removed: true, due: true }) }))).toEqual([[B, 'preserve', 'reminder_past', null]]);
    expect(rows([removed], state({ tasks: new Map([[B, { gone: true }]]), reminders: reminders({ removed: false, due: false }, { removed: true, due: false }) }))).toEqual([[B, 'conflict', 'task_gone', null]]);
    expect(rows([added, removed], state())).toEqual([]);
    expect(rows([added, activity('remove_reminder', A, payload(R1), null)], state({ reminders: reminders({ removed: true, due: false }, { removed: false, due: false }) }))).toEqual([]);
  });

  it('attachments: added ones detach, removed ones re-link unless task_gone, doc_gone, file_gone or re-attached in same or later session', () => {
    const F1 = uuid(31);
    const F2 = uuid(32);
    const A1 = uuid(41);
    const A2 = uuid(42);
    const A3 = uuid(43);
    const D1 = uuid(51);
    const D2 = uuid(52);
    const payload = (attachmentId: string, fileId: string, name: string) => ({ attachmentId, fileId, name });
    const docActivity = (operation: string, itemId: string, before: unknown, after: unknown): TaskWriteActivity => ({
      ...activity(operation, itemId, before, after),
      itemType: 'doc',
    });
    const added = activity('add_attachment', A, null, payload(A1, F1, 'contract.pdf'));
    const removed = activity('remove_attachment', B, payload(A2, F2, 'summary.md'), null);
    const docAdded = docActivity('add_attachment', D1, null, payload(A1, F1, 'contract.pdf'));
    const docRemoved = docActivity('remove_attachment', D2, payload(A2, F2, 'summary.md'), null);

    expect(touchedAttachmentFiles([added, removed, added, activity('set_recurrence', A, null, daily)])).toEqual([
      { ownerId: A, fileId: F1 },
      { ownerId: B, fileId: F2 },
    ]);
    expect(taskWriteTaskIds([added, docAdded, activity('set_recurrence', B, null, daily)])).toEqual([A, B]);
    expect(touchedDocIds([added, docAdded, docRemoved])).toEqual([D1, D2]);

    const pairState = (
      p1: { activeAttachmentId: string | null; fileAvailable: boolean },
      p2: { activeAttachmentId: string | null; fileAvailable: boolean },
    ) =>
      new Map([
        [attachmentPairKey(A, F1), p1],
        [attachmentPairKey(B, F2), p2],
      ]);

    expect(
      rows(
        [added, removed],
        state({ attachments: pairState({ activeAttachmentId: A1, fileAvailable: true }, { activeAttachmentId: null, fileAvailable: true }) }),
      ),
    ).toEqual([
      [A, 'restore', 'attachment_added_by_session', 'remove_attachment'],
      [B, 'restore', 'attachment_removed_by_session', 'recreate_attachment'],
    ]);

    const detachThenReattach = [
      activity('remove_attachment', A, payload(A1, F1, 'contract.pdf'), null),
      activity('add_attachment', A, null, payload(A3, F1, 'contract.pdf')),
    ];
    expect(
      rows(
        detachThenReattach,
        state({ attachments: new Map([[attachmentPairKey(A, F1), { activeAttachmentId: A3, fileAvailable: true }]]) }),
      ),
    ).toEqual([]);

    expect(
      rows(
        [added, removed],
        state({ attachments: pairState({ activeAttachmentId: null, fileAvailable: true }, { activeAttachmentId: A3, fileAvailable: true }) }),
      ),
    ).toEqual([]);

    expect(
      rows([removed], state({ attachments: new Map([[attachmentPairKey(B, F2), { activeAttachmentId: null, fileAvailable: false }]]) })),
    ).toEqual([[B, 'conflict', 'file_gone', null]]);
    expect(
      rows([removed], state({ tasks: new Map([[B, { gone: true }]]), attachments: new Map([[attachmentPairKey(B, F2), { activeAttachmentId: null, fileAvailable: true }]]) })),
    ).toEqual([[B, 'conflict', 'task_gone', null]]);
    expect(
      rows([docRemoved], state({ attachments: new Map([[attachmentPairKey(D2, F2), { activeAttachmentId: null, fileAvailable: true }]]) })),
    ).toEqual([[D2, 'conflict', 'doc_gone', null]]);
    expect(
      rows(
        [docAdded, docRemoved],
        state({
          docs: new Map([
            [D1, { gone: false }],
            [D2, { gone: true }],
          ]),
          attachments: new Map([
            [attachmentPairKey(D1, F1), { activeAttachmentId: A1, fileAvailable: true }],
            [attachmentPairKey(D2, F2), { activeAttachmentId: null, fileAvailable: true }],
          ]),
        }),
      ),
    ).toEqual([
      [D1, 'restore', 'attachment_added_by_session', 'remove_attachment'],
      [D2, 'conflict', 'doc_gone', null],
    ]);
    expect(rows([added, removed], state())).toEqual([]);
    expect(rows([added, activity('remove_attachment', A, payload(A1, F1, 'contract.pdf'), null)], state())).toEqual([]);
    expect(
      planTaskWritesUndo([added], state({ compensated: new Set([added.id]), attachments: new Map([[attachmentPairKey(A, F1), { activeAttachmentId: A1, fileAvailable: true }]]) })),
    ).toEqual({ items: [], alreadyUndone: 1 });
  });
});

describe('the session undo of the links to docs (pure rule)', () => {
  const D = uuid(61);
  const E = uuid(62);
  const DL1 = uuid(71);
  const DL2 = uuid(72);
  const docLinkWrite = (operation: 'add_link' | 'remove_link', linkId: string, taskId: string, docId: string, docFirst = false) => {
    const own = { linkId, relation: 'related', otherKind: 'doc', ref: 'DOC-1' };
    const theirs = { linkId, relation: 'related', otherKind: 'task', ref: 'TASK-1' };
    const [ownBefore, ownAfter, theirBefore, theirAfter] = operation === 'add_link' ? [null, own, null, theirs] : [own, null, theirs, null];
    const task: TaskWriteActivity = { ...activity(operation, taskId, ownBefore, ownAfter), itemType: 'task' };
    const doc: TaskWriteActivity = { ...activity(operation, docId, theirBefore, theirAfter), itemType: 'doc' };
    return docFirst ? [doc, task] : [task, doc];
  };
  const withDocs = (docs: ReadonlyArray<readonly [string, boolean]>, overrides: Partial<TaskWritesState> = {}) =>
    state({ docs: new Map(docs.map(([id, gone]) => [id, { gone }])), ...overrides });

  it('[core:undo-plan-doc-links] the doc side of a link only names the doc: the task side sets the group, even when the doc comes first', () => {
    const writes = [...docLinkWrite('add_link', DL1, A, D, true), ...docLinkWrite('remove_link', DL2, B, E)];
    expect(touchedLinkIds(writes)).toEqual([DL1, DL2]);
    expect(taskWriteTaskIds(writes)).toEqual([A, B]);
    expect(touchedDocIds(writes)).toEqual([D, E]);
    expect(docLinkItemIds(writes)).toEqual([A, D, B, E]);
    expect(linksToRemove(writes, new Set([DL1, DL2]), new Set())).toEqual([DL1]);
    expect(linksToRecreate(writes)).toEqual([{ linkId: DL2, taskId: B, otherId: E, otherKind: 'doc', relation: 'related' }]);
    const [, docSide] = docLinkWrite('add_link', DL1, A, D);
    expect(touchedLinkIds(docSide === undefined ? [] : [docSide])).toEqual([]);
    expect(docLinkItemIds(docSide === undefined ? [] : [docSide])).toEqual([]);
    const [taskSide] = docLinkWrite('add_link', DL1, A, D);
    expect(docLinkItemIds(taskSide === undefined ? [] : [taskSide])).toEqual([]);
    expect(linksToRemove(writes, new Set([DL1]), new Set([D]))).toEqual([]);
  });

  it('[core:undo-plan-doc-links] a link the session created is removed if it is still there, from the task, with the doc as the subject', () => {
    const writes = docLinkWrite('add_link', DL1, A, D, true);
    const plan = planTaskWritesUndo(writes, withDocs([[D, false]], { links: new Set([DL1]) })).items;
    expect(plan).toEqual([
      {
        taskId: A,
        effect: 'restore',
        reason: 'link_added_by_session',
        subject: { kind: 'link', relation: 'related', otherId: D, otherKind: 'doc' },
        compensatedActivityId: writes[1]?.id,
        action: { kind: 'remove_link', linkId: DL1, taskId: A, otherKind: 'doc' },
      },
    ]);
    expect(planTaskWritesUndo(writes, withDocs([[D, false]])).items).toEqual([]);
    expect(planTaskWritesUndo(writes, withDocs([[D, false]], { compensated: new Set([writes[1]?.id ?? '']) }))).toEqual({ items: [], alreadyUndone: 1 });
  });

  it('[core:undo-plan-doc-links] a link the session removed comes back, or is a conflict with the reason (task_gone, doc_gone, links_limit), or nothing when it is already there', () => {
    const writes = docLinkWrite('remove_link', DL2, B, E, true);
    const row = (current: TaskWritesState) => planTaskWritesUndo(writes, current).items.map((item) => [item.effect, item.reason, item.action?.kind ?? null]);
    expect(row(withDocs([[E, false]]))).toEqual([['restore', 'link_removed_by_session', 'recreate_link']]);
    expect(planTaskWritesUndo(writes, withDocs([[E, false]])).items[0]?.action).toEqual({ kind: 'recreate_link', taskId: B, otherId: E, otherKind: 'doc', relation: 'related' });
    expect(row(withDocs([[E, true]]))).toEqual([['conflict', 'doc_gone', null]]);
    expect(row(state({ tasks: new Map([[B, { gone: true }]]), docs: new Map([[E, { gone: false }]]) }))).toEqual([['conflict', 'task_gone', null]]);
    expect(row(withDocs([[E, false]], { refusals: new Map([[DL2, 'links_limit']]) }))).toEqual([['conflict', 'links_limit', null]]);
    expect(row(withDocs([[E, false]], { refusals: new Map([[DL2, 'already_linked']]) }))).toEqual([]);
    const [purgedTaskSide] = docLinkWrite('remove_link', DL2, B, E);
    expect(planTaskWritesUndo(purgedTaskSide === undefined ? [] : [purgedTaskSide], state()).items.map((item) => item.reason)).toEqual(['doc_gone']);
    expect(row(state())).toEqual([['conflict', 'doc_gone', null]]);
    const end = { taskId: B, otherId: E, otherKind: 'doc' } as const;
    expect(linkMayComeBack(end, withDocs([[E, false]]))).toBe(true);
    expect(linkMayComeBack(end, withDocs([[E, true]]))).toBe(false);
    expect(linkMayComeBack(end, withDocs([[E, false]], { settled: new Set([E]) }))).toBe(false);
  });
});

describe('the normalized requests of the agent task writes', () => {
  it('link_tasks: the kind becomes the relation, and the task itself is self_link on otherTaskId', () => {
    expect(normalizeAgentLinkTasksInput(A, { otherTaskId: B, kind: 'blocked_by' })).toEqual({ taskId: A, otherTaskId: B, relation: 'blocked_by' });
    expect(() => normalizeAgentLinkTasksInput(A, { otherTaskId: A, kind: 'blocks' })).toThrow(DomainFailure);
    expect(() => normalizeAgentLinkTasksInput(A, { otherTaskId: B, kind: 'mentions' })).toThrow(DomainFailure);
  });

  it('[core:agent-link-doc-input] link_doc: the doc as the call named it (id in lower case, ref canonical), validated; unlink_doc: the task and the link id', () => {
    const docId = uuid(61);
    expect(normalizeAgentLinkDocInput(A, { doc: docId })).toEqual({ taskId: A, doc: { by: 'id', id: docId } });
    expect(normalizeAgentLinkDocInput(A, { doc: docId.toUpperCase() })).toEqual({ taskId: A, doc: { by: 'id', id: docId } });
    expect(normalizeAgentLinkDocInput(A, { doc: 'DOC-7' })).toEqual({ taskId: A, doc: { by: 'ref', ref: 'DOC-7' } });
    expect(normalizeAgentLinkDocInput(A, { doc: docId })).not.toEqual(normalizeAgentLinkDocInput(A, { doc: 'DOC-7' }));
    expect(() => normalizeAgentLinkDocInput('x', { doc: 'DOC-7' })).toThrow(DomainFailure);
    expect(() => normalizeAgentLinkDocInput(A, { doc: 'TASK-7' })).toThrow(DomainFailure);
    expect(() => normalizeAgentLinkDocInput(A, {})).toThrow(DomainFailure);
    expect(normalizeAgentUnlinkDocInput(A, { linkId: L1 })).toEqual({ taskId: A, linkId: L1 });
    expect(() => normalizeAgentUnlinkDocInput('x', { linkId: L1 })).toThrow(DomainFailure);
    expect(() => normalizeAgentUnlinkDocInput(A, { linkId: 'x' })).toThrow(DomainFailure);
  });

  it('unlink_tasks and remove_reminder: the task and the id, both validated', () => {
    expect(normalizeAgentUnlinkTasksInput(A, { linkId: L1 })).toEqual({ taskId: A, linkId: L1 });
    expect(() => normalizeAgentUnlinkTasksInput('x', { linkId: L1 })).toThrow(DomainFailure);
    expect(() => normalizeAgentUnlinkTasksInput(A, { linkId: 'x' })).toThrow(DomainFailure);
    expect(normalizeAgentRemoveReminderInput(A, { reminderId: R1 })).toEqual({ taskId: A, reminderId: R1 });
    expect(() => normalizeAgentRemoveReminderInput('x', { reminderId: R1 })).toThrow(DomainFailure);
    expect(() => normalizeAgentRemoveReminderInput(A, {})).toThrow(DomainFailure);
  });

  it('set_task_recurrence: the rule normalized as the person does, or null', () => {
    expect(normalizeAgentSetTaskRecurrenceInput(A, { recurrence: { rule: { kind: 'weekly', weekdays: [3, 1, 3] }, from: 'due' } })).toEqual({
      taskId: A,
      recurrence: { rule: { kind: 'weekly', weekdays: [1, 3] }, from: 'due' },
    });
    expect(normalizeAgentSetTaskRecurrenceInput(A, { recurrence: null })).toEqual({ taskId: A, recurrence: null });
  });

  it('add_reminder: the instant in UTC, so the same instant in another offset is the same request', () => {
    expect(normalizeAgentAddReminderInput(A, { trigger: { kind: 'at', at: '2099-01-01T03:00:00+03:00' } })).toEqual(normalizeAgentAddReminderInput(A, { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } }));
    expect(normalizeAgentAddReminderInput(A, { trigger: { kind: 'before_due', daysBefore: 1, time: '09:00' } }).trigger).toEqual({ kind: 'before_due', daysBefore: 1, time: '09:00' });
    expect(() => normalizeAgentAddReminderInput('x', { trigger: { kind: 'at', at: '2099-01-01T00:00:00Z' } })).toThrow(DomainFailure);
    expect(() => normalizeAgentAddReminderInput(A, { trigger: { kind: 'at', at: 'tomorrow' } })).toThrow(DomainFailure);
  });
});
