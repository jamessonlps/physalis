import { describe, expect, it } from 'vitest';

import {
  STATUSES_PER_LIST_MAX,
  STATUS_NAME_MAX,
  describeReplacementMove,
  destinationGroups,
  lastInGroupReason,
  needsDestination,
  normalizeStatusName,
  orderedStatuses,
  pluralInteger,
  previewReplacement,
  statusLimitReached,
  statusNameError,
  statusPlaceAt,
  statusStepPlace,
  statusUsageLabel,
  suggestDestination,
  type ListStatusItem,
  type StatusDraft,
} from '#lib/statuses';

function item(id: string, name: string, group: ListStatusItem['group'], taskCount = 0, archivedCount = 0): ListStatusItem {
  return { id, name, color: 'gray', group, taskCount, archivedCount };
}

const video: ListStatusItem[] = [
  item('idea', 'Idea', 'not-started', 2),
  item('script', 'Script', 'active', 12),
  item('recording', 'Recording', 'active', 3, 1),
  item('edit', 'Editing', 'active'),
  item('published', 'Published', 'closed', 5),
];

describe('rules of the status editor', () => {
  it('[ui:status-rules] the name is valid from 1 to 50 characters, normalized, and does not repeat another one ignoring case', () => {
    expect(statusNameError('Final script', video)).toBeNull();
    expect(statusNameError('   ', video)).toBe('Give the status a name.');
    expect(statusNameError('a'.repeat(STATUS_NAME_MAX), video)).toBeNull();
    expect(statusNameError('a'.repeat(STATUS_NAME_MAX + 1), video)).toBe('Use up to 50 characters.');
    expect(statusNameError('  script ', video)).toBe('A status with this name already exists.');
    expect(statusNameError('Recording', video)).toBe('A status with this name already exists.');
    expect(statusNameError('SCRIPT', video, 'script')).toBeNull();
    expect(normalizeStatusName('  Recording ')).toBe('Recording');
  });

  it('[ui:status-rules] up to 30 statuses per list', () => {
    const many = Array.from({ length: STATUSES_PER_LIST_MAX }, (_, index) => item(`s${String(index)}`, `Stage ${String(index)}`, 'active'));
    expect(statusLimitReached(many.slice(0, STATUSES_PER_LIST_MAX - 1))).toBe(false);
    expect(statusLimitReached(many)).toBe(true);
  });

  it('[ui:status-rules] the last one of "Not started" or "Closed" does not leave and does not change group; Active can', () => {
    expect(lastInGroupReason(video, 'idea')).toBe('This is the last status in Not started. Every list needs at least one.');
    expect(lastInGroupReason(video, 'published')).toBe('This is the last status in Closed. Every list needs at least one.');
    expect(lastInGroupReason(video, 'script')).toBeNull();
    const onlyActive = [...video.filter((status) => status.id !== 'recording' && status.id !== 'edit')];
    expect(lastInGroupReason(onlyActive, 'script')).toBeNull();
    const twoClosed = [...video, item('canceled', 'Canceled', 'closed')];
    expect(lastInGroupReason(twoClosed, 'published')).toBeNull();
    expect(lastInGroupReason(video, 'nonexistent')).toBeNull();
  });

  it('[ui:status-rules] deleting a status with tasks, archived ones included, requires a target', () => {
    expect(needsDestination(item('a', 'A', 'active', 0, 0))).toBe(false);
    expect(needsDestination(item('a', 'A', 'active', 1, 0))).toBe(true);
    expect(needsDestination(item('a', 'A', 'active', 0, 2))).toBe(true);
  });

  it('[ui:status-rules] the suggested target is from the same group, then "Not started", then whatever is left', () => {
    expect(suggestDestination(video, 'script')).toBe('recording');
    expect(suggestDestination(video, 'edit')).toBe('script');
    expect(suggestDestination(video, 'published')).toBe('idea');
    const onlyTwo = [item('a', 'A', 'closed'), item('b', 'B', 'closed')];
    expect(suggestDestination(onlyTwo, 'a')).toBe('b');
    expect(suggestDestination([item('a', 'A', 'closed')], 'a')).toBeNull();
    expect(suggestDestination([item('a', 'A', 'active'), item('b', 'B', 'closed')], 'a')).toBe('b');
  });

  it('[ui:status-rules] the target Select lists the other statuses by group, with no empty group', () => {
    const groups = destinationGroups(video, 'script');
    expect(groups.map((entry) => entry.group)).toEqual(['not-started', 'active', 'closed']);
    expect(groups[1]?.items.map((status) => status.id)).toEqual(['recording', 'edit']);
    expect(destinationGroups([item('a', 'A', 'active'), item('b', 'B', 'closed')], 'a').map((entry) => entry.group)).toEqual(['closed']);
  });

  it('[ui:status-rules] the order is (group, position), whatever the arrival order', () => {
    const shuffled = [video[4], video[1], video[0], video[2], video[3]].flatMap((status) => (status ? [status] : []));
    expect(orderedStatuses(shuffled).map((status) => status.id)).toEqual(['idea', 'script', 'recording', 'edit', 'published']);
  });

  it('[ui:status-rules] reordering returns the neighbors of the new position, and nothing when it does not change', () => {
    const ids = ['script', 'recording', 'edit'];
    expect(statusPlaceAt(ids, 'script', 2)).toEqual({ beforeStatusId: 'edit', afterStatusId: null });
    expect(statusPlaceAt(ids, 'edit', 0)).toEqual({ beforeStatusId: null, afterStatusId: 'script' });
    expect(statusPlaceAt(ids, 'edit', 1)).toEqual({ beforeStatusId: 'script', afterStatusId: 'recording' });
    expect(statusPlaceAt(ids, 'recording', 1)).toBeNull();
    expect(statusPlaceAt(ids, 'recording', 3)).toBeNull();
    expect(statusPlaceAt(ids, 'recording', -1)).toBeNull();
    expect(statusPlaceAt(ids, 'other', 0)).toBeNull();
  });

  it('[ui:status-rules] moving left or right stays within the group and stops at the edges', () => {
    expect(statusStepPlace(video, 'recording', -1)).toEqual({ beforeStatusId: null, afterStatusId: 'script' });
    expect(statusStepPlace(video, 'recording', 1)).toEqual({ beforeStatusId: 'edit', afterStatusId: null });
    expect(statusStepPlace(video, 'script', -1)).toBeNull();
    expect(statusStepPlace(video, 'edit', 1)).toBeNull();
    expect(statusStepPlace(video, 'idea', 1)).toBeNull();
    expect(statusStepPlace(video, 'nonexistent', 1)).toBeNull();
  });

  it('[ui:status-rules] the numbers in the phrases follow the Brazilian format', () => {
    expect(pluralInteger(1, 'task', 'tasks')).toBe('1 task');
    expect(pluralInteger(1284, 'task', 'tasks')).toBe('1,284 tasks');
    expect(describeReplacementMove({ from: item('a', 'A', 'active', 1000), to: { name: 'B', color: 'gray', group: 'active' }, taskCount: 1000, archivedCount: 0 })).toBe(
      '1,000 tasks from A go to B',
    );
  });

  it('[ui:status-rules] the use of a status states the open tasks and the archived ones', () => {
    expect(statusUsageLabel(item('a', 'A', 'active'))).toBe('No tasks');
    expect(statusUsageLabel(item('a', 'A', 'active', 1))).toBe('1 task');
    expect(statusUsageLabel(item('a', 'A', 'active', 3, 1))).toBe('3 tasks and 1 archived');
    expect(statusUsageLabel(item('a', 'A', 'active', 0, 2))).toBe('2 archived');
  });
});

const defaultOne: StatusDraft[] = [
  { name: 'To do', color: 'gray', group: 'not-started' },
  { name: 'In progress', color: 'blue', group: 'active' },
  { name: 'Done', color: 'green', group: 'closed' },
];

const contentValue: StatusDraft[] = [
  { name: 'Idea', color: 'gray', group: 'not-started' },
  { name: 'Script', color: 'purple', group: 'active' },
  { name: 'Recording', color: 'orange', group: 'active' },
  { name: 'Published', color: 'green', group: 'closed' },
];

describe('preview of applying a template or copying', () => {
  it('[ui:status-replacement-preview] same name and same group are kept; the rest goes to the first one of the group in the new set', () => {
    const preview = previewReplacement(video, contentValue);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.kept.map((status) => status.id)).toEqual(['idea', 'script', 'recording', 'published']);
    expect(preview.removed.map((status) => status.id)).toEqual(['edit']);
    expect(preview.moves).toEqual([]);
    expect(preview.movedCount).toBe(0);
  });

  it('[ui:status-replacement-preview] the tasks of the ones that leave, archived ones included, go to the first status of the same group', () => {
    const preview = previewReplacement(video, defaultOne);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.kept).toEqual([]);
    expect(preview.moves.map((move) => [move.from.id, move.to.name, move.taskCount, move.archivedCount])).toEqual([
      ['idea', 'To do', 2, 0],
      ['script', 'In progress', 12, 0],
      ['recording', 'In progress', 3, 1],
      ['published', 'Done', 5, 0],
    ]);
    expect(preview.movedCount).toBe(23);
  });

  it('[ui:status-replacement-preview] the name is compared ignoring case, but the group must be the same', () => {
    const next: StatusDraft[] = [
      { name: 'IDEA', color: 'gray', group: 'not-started' },
      { name: 'Script', color: 'purple', group: 'not-started' },
      { name: 'Published', color: 'green', group: 'closed' },
    ];
    const preview = previewReplacement(video, next);
    expect(preview.ok).toBe(false);
    if (preview.ok) return;
    expect(preview.group).toBe('active');
    expect(preview.reason).toBe('12 tasks in Script need a status in Active, and the set has none.');
  });

  it('[ui:status-replacement-preview] a required group with no status in the new set blocks, whether it has tasks or not', () => {
    const withoutClosed = defaultOne.filter((draft) => draft.group !== 'closed');
    const preview = previewReplacement([item('a', 'To do', 'not-started'), item('c', 'Done', 'closed')], withoutClosed);
    expect(preview).toEqual({ ok: false, group: 'closed', reason: 'The set has no status in Closed. Every list needs at least one.' });
    const withoutNotStarted = previewReplacement(video, defaultOne.filter((draft) => draft.group !== 'not-started'));
    expect(withoutNotStarted.ok).toBe(false);
  });

  it('[ui:status-replacement-preview] Active with no status in the new set only blocks when there is a task to move', () => {
    const withoutActive = defaultOne.filter((draft) => draft.group !== 'active');
    const withTask = previewReplacement([item('a', 'To do', 'not-started'), item('x', 'Ongoing', 'active', 1), item('c', 'Done', 'closed')], withoutActive);
    expect(withTask).toEqual({ ok: false, group: 'active', reason: '1 task in Ongoing needs a status in Active, and the set has none.' });
    const emptyOne = previewReplacement([item('a', 'To do', 'not-started'), item('x', 'Ongoing', 'active'), item('c', 'Done', 'closed')], withoutActive);
    expect(emptyOne.ok).toBe(true);
    if (!emptyOne.ok) return;
    expect(emptyOne.removed.map((status) => status.id)).toEqual(['x']);
  });

  it('[ui:status-replacement-preview] the phrase says how many tasks go from where to where, in the singular and the plural', () => {
    const [idea, script, recording] = video;
    if (!idea || !script || !recording) throw new Error('incomplete fixture');
    const to = { name: 'Script', color: 'purple', group: 'active' } as const;
    expect(describeReplacementMove({ from: script, to, taskCount: 12, archivedCount: 0 })).toBe('12 tasks from Script go to Script');
    expect(describeReplacementMove({ from: idea, to, taskCount: 1, archivedCount: 0 })).toBe('1 task from Idea goes to Script');
    expect(describeReplacementMove({ from: recording, to, taskCount: 3, archivedCount: 1 })).toBe('3 tasks and 1 archived from Recording go to Script');
    expect(describeReplacementMove({ from: recording, to, taskCount: 0, archivedCount: 1 })).toBe('1 archived task from Recording goes to Script');
    expect(describeReplacementMove({ from: recording, to, taskCount: 0, archivedCount: 2 })).toBe('2 archived tasks from Recording go to Script');
  });
});
