import { conflict, STATUSES_PER_LIST_MAX, validation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  assertGroupChangeAllowed,
  assertGroupsCovered,
  assertWithinLimit,
  compareStatusOrder,
  endOfGroup,
  firstOfGroup,
  normalizeCreateStatusInput,
  normalizeDeleteStatusInput,
  normalizeReorderStatusInput,
  normalizeReplaceStatusesInput,
  normalizeStatusName,
  normalizeUpdateStatusInput,
  planReplacement,
  planStatusDeletion,
  planStatusReorder,
  statusNameKey,
  templateEntries,
  type CurrentStatus,
  type RankedStatus,
} from './statuses.ts';

const LIST = '019a0000-0000-7000-8000-000000001100';
const OTHER_LIST = '019a0000-0000-7000-8000-000000001101';
const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function errorOf(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof DomainFailure) return error.error;
    throw error;
  }
  throw new Error('should refuse');
}

const invalid = (path: (string | number)[], code: string) => validation([{ path, code }]);

const status = (n: number, group: RankedStatus['group'], position: string): RankedStatus => ({ id: id(n), group, position });

describe('[core:status-pure-rules] normalizing the requests', () => {
  it('[core:status-pure-rules] the name goes to NFC, 1 to 50 after NFC and without NUL; the name key is NFC in lowercase', () => {
    expect(normalizeStatusName('Re\u0301sume\u0301')).toBe('R\u00e9sum\u00e9');
    expect(errorOf(() => normalizeStatusName('a\u0000b'))).toEqual(invalid(['name'], 'invalid_character'));
    expect(errorOf(() => normalizeStatusName('\u0958'.repeat(26)))).toEqual(invalid(['name'], 'too_big'));
    expect(statusNameKey('RE\u0301SUME\u0301')).toBe('r\u00e9sum\u00e9');
  });

  it('[core:status-pure-rules] create, edit, reorder and delete: ids checked, missing fields become null and an empty PATCH is empty_changes', () => {
    expect(normalizeCreateStatusInput(LIST, { name: ' Script ', color: 'purple', group: 'active' })).toEqual({ listId: LIST, name: 'Script', color: 'purple', group: 'active' });
    expect(errorOf(() => normalizeCreateStatusInput('x', { name: 'a', color: 'gray', group: 'active' }))).toEqual(invalid(['listId'], 'invalid_format'));
    expect(normalizeUpdateStatusInput(LIST, id(1), { color: 'red' })).toEqual({ listId: LIST, statusId: id(1), name: null, color: 'red', group: null });
    expect(normalizeUpdateStatusInput(LIST, id(1), { name: 'New', group: 'closed' })).toEqual({ listId: LIST, statusId: id(1), name: 'New', color: null, group: 'closed' });
    expect(errorOf(() => normalizeUpdateStatusInput(LIST, id(1), {}))).toEqual(invalid([], 'empty_changes'));
    expect(errorOf(() => normalizeUpdateStatusInput(LIST, 'y', { name: 'a' }))).toEqual(invalid(['statusId'], 'invalid_format'));
    expect(normalizeReorderStatusInput(LIST, id(1), { beforeStatusId: id(2), afterStatusId: null })).toEqual({ listId: LIST, statusId: id(1), beforeStatusId: id(2), afterStatusId: null });
    expect(normalizeDeleteStatusInput(LIST, id(1), {})).toEqual({ listId: LIST, statusId: id(1), targetStatusId: null });
    expect(normalizeDeleteStatusInput(LIST, id(1), { targetStatusId: id(2) })).toEqual({ listId: LIST, statusId: id(1), targetStatusId: id(2) });
  });

  it('[core:status-pure-rules] replace: the template must exist and the source list cannot be itself', () => {
    expect(normalizeReplaceStatusesInput(LIST, { source: { kind: 'template', templateId: 'kanban' } })).toEqual({ listId: LIST, source: { kind: 'template', templateId: 'kanban' } });
    expect(normalizeReplaceStatusesInput(LIST, { source: { kind: 'list', listId: OTHER_LIST } })).toEqual({ listId: LIST, source: { kind: 'list', listId: OTHER_LIST } });
    expect(errorOf(() => normalizeReplaceStatusesInput(LIST, { source: { kind: 'template', templateId: 'scrum' } }))).toEqual(invalid(['source', 'templateId'], 'unknown_template'));
    expect(errorOf(() => normalizeReplaceStatusesInput(LIST, { source: { kind: 'list', listId: LIST } }))).toEqual(invalid(['source', 'listId'], 'same_list'));
    expect(templateEntries('kanban', 'en').map((entry) => entry.name)).toEqual(['Backlog', 'To do', 'In progress', 'In review', 'Done']);
    expect(templateEntries('scrum', 'pt-BR')).toEqual([]);
  });
});

describe('[core:status-pure-rules] invariants and the first of the group', () => {
  it('[core:status-pure-rules] the order is group, position by bytes and id; the first of the group is the default; an empty group has none', () => {
    const rows = [status(5, 'closed', 'a0'), status(4, 'active', 'b0'), status(3, 'active', 'B0'), status(2, 'not_started', 'a1'), status(1, 'not_started', 'a1')];
    expect([...rows].sort(compareStatusOrder).map((row) => row.id)).toEqual([id(1), id(2), id(3), id(4), id(5)]);
    expect(compareStatusOrder(rows[0] ?? status(0, 'active', 'a'), rows[0] ?? status(0, 'active', 'a'))).toBe(0);
    expect(firstOfGroup(rows, 'not_started')?.id).toBe(id(1));
    expect(firstOfGroup(rows, 'active')?.id).toBe(id(3));
    expect(firstOfGroup([status(1, 'closed', 'a0')], 'active')).toBeUndefined();
  });

  it('[core:status-pure-rules] not_started and closed never become empty; active can; the limit is 30', () => {
    expect(() => { assertGroupsCovered(['not_started', 'closed'], ['statusId']); }).not.toThrow();
    expect(errorOf(() => { assertGroupsCovered(['not_started', 'active'], ['source']); })).toEqual(invalid(['source'], 'last_in_group'));
    expect(errorOf(() => { assertGroupsCovered(['closed'], ['statusId']); })).toEqual(invalid(['statusId'], 'last_in_group'));
    expect(() => { assertWithinLimit(STATUSES_PER_LIST_MAX); }).not.toThrow();
    expect(errorOf(() => { assertWithinLimit(STATUSES_PER_LIST_MAX + 1); })).toEqual(invalid([], 'status_limit'));
    const rows = [status(1, 'not_started', 'a0'), status(2, 'closed', 'a0'), status(3, 'closed', 'a1')];
    expect(errorOf(() => { assertGroupChangeAllowed(rows, id(1), 'active'); })).toEqual(invalid(['group'], 'last_in_group'));
    expect(() => { assertGroupChangeAllowed(rows, id(2), 'active'); }).not.toThrow();
  });

  it('[core:status-pure-rules] the end of the group comes after its highest position, not counting the status itself; an empty group starts at a0', () => {
    const rows = [status(1, 'active', 'a5'), status(2, 'active', 'a1'), status(3, 'closed', 'z9')];
    expect(endOfGroup(rows, 'active')).toBe('a6');
    expect(endOfGroup(rows, 'active', id(1))).toBe('a2');
    expect(endOfGroup(rows, 'not_started')).toBe('a0');
  });
});

describe('[core:status-pure-rules] reordering within the group', () => {
  const group = [status(1, 'active', 'a0'), status(2, 'active', 'a1'), status(3, 'active', 'a2')];
  const request = (statusId: string, beforeStatusId: string | null, afterStatusId: string | null) => normalizeReorderStatusInput(LIST, statusId, { beforeStatusId, afterStatusId });

  it('[core:status-pure-rules] after the before neighbor, before the after neighbor, at the end with no neighbors; the same place changes nothing', () => {
    expect(planStatusReorder(group, request(id(3), id(1), null))).toEqual({ unchanged: false, position: 'a0V', updates: [{ id: id(3), position: 'a0V' }] });
    expect(planStatusReorder(group, request(id(1), null, id(3)))).toEqual({ unchanged: false, position: 'a1V', updates: [{ id: id(1), position: 'a1V' }] });
    expect(planStatusReorder(group, request(id(1), null, null))).toEqual({ unchanged: false, position: 'a3', updates: [{ id: id(1), position: 'a3' }] });
    expect(planStatusReorder(group, request(id(1), id(2), id(3)))).toEqual({ unchanged: false, position: 'a1V', updates: [{ id: id(1), position: 'a1V' }] });
    expect(planStatusReorder(group, request(id(3), null, null))).toEqual({ unchanged: true });
    expect(planStatusReorder(group, request(id(2), id(1), id(3)))).toEqual({ unchanged: true });
  });

  it('[core:status-pure-rules] a neighbor outside the group, the status itself or the out-of-order pair is conflict order', () => {
    expect(errorOf(() => planStatusReorder(group, request(id(1), id(9), null)))).toEqual(conflict('order'));
    expect(errorOf(() => planStatusReorder(group, request(id(1), null, id(9))))).toEqual(conflict('order'));
    expect(errorOf(() => planStatusReorder(group, request(id(1), id(1), null)))).toEqual(conflict('order'));
    expect(errorOf(() => planStatusReorder(group, request(id(1), id(3), id(2))))).toEqual(conflict('order'));
  });

  it('[core:status-pure-rules] with no gap between the neighbors, the whole group is renumbered in the new order (at the top and in the middle)', () => {
    const tied = [status(1, 'closed', 'a2'), status(2, 'closed', 'a3'), status(3, 'closed', 'a3')];
    expect(planStatusReorder(tied, request(id(1), id(2), id(3)))).toEqual({
      unchanged: false,
      position: 'a1',
      updates: [
        { id: id(2), position: 'a0' },
        { id: id(1), position: 'a1' },
        { id: id(3), position: 'a2' },
      ],
    });
    const invalidKeys = [status(1, 'closed', 'a0'), status(2, 'closed', '!!'), status(3, 'closed', 'a1')];
    expect(planStatusReorder(invalidKeys, request(id(3), null, id(2)))).toEqual({
      unchanged: false,
      position: 'a0',
      updates: [
        { id: id(3), position: 'a0' },
        { id: id(2), position: 'a1' },
        { id: id(1), position: 'a2' },
      ],
    });
  });
});

describe('[core:status-pure-rules] deleting with a target', () => {
  const rows = [status(1, 'not_started', 'a0'), status(2, 'active', 'a0'), status(3, 'active', 'a1'), status(4, 'closed', 'a0')];
  const doomed = (n: number) => rows.find((row) => row.id === id(n)) ?? status(0, 'active', 'a0');

  it('[core:status-pure-rules] the last not_started or closed does not leave; the target is not itself; with a live task the target is required', () => {
    expect(errorOf(() => planStatusDeletion(rows, doomed(1), id(2), { live: 0, rows: 0 }))).toEqual(invalid(['statusId'], 'last_in_group'));
    expect(errorOf(() => planStatusDeletion(rows, doomed(4), null, { live: 0, rows: 0 }))).toEqual(invalid(['statusId'], 'last_in_group'));
    expect(errorOf(() => planStatusDeletion(rows, doomed(2), id(2), { live: 3, rows: 3 }))).toEqual(invalid(['targetStatusId'], 'destination_is_source'));
    expect(errorOf(() => planStatusDeletion(rows, doomed(2), null, { live: 1, rows: 1 }))).toEqual(invalid(['targetStatusId'], 'destination_required'));
  });

  it('[core:status-pure-rules] with a target, it applies; with no rows at all, nothing moves; only deleted ones go to the first of the group or to the first not_started', () => {
    expect(planStatusDeletion(rows, doomed(2), id(4), { live: 5, rows: 6 })).toBe(id(4));
    expect(planStatusDeletion(rows, doomed(2), id(4), { live: 0, rows: 0 })).toBe(id(4));
    expect(planStatusDeletion(rows, doomed(2), null, { live: 0, rows: 0 })).toBeNull();
    expect(planStatusDeletion(rows, doomed(2), null, { live: 0, rows: 2 })).toBe(id(3));
    const lonelyActive = rows.filter((row) => row.id !== id(3));
    expect(planStatusDeletion(lonelyActive, doomed(2), null, { live: 0, rows: 2 })).toBe(id(1));
    const twoTodo = [status(4, 'closed', 'a0'), status(6, 'not_started', 'a5'), doomed(2), status(7, 'not_started', 'a1')];
    expect(planStatusDeletion(twoTodo, doomed(2), null, { live: 0, rows: 1 })).toBe(id(7));
  });
});

describe('[core:status-pure-rules] replacement plan', () => {
  const unused = { live: 0, rows: 0 };
  const current: CurrentStatus[] = [
    { id: id(1), name: 'To do', group: 'not_started', usage: { live: 2, rows: 2 } },
    { id: id(2), name: 'in progress', group: 'active', usage: { live: 1, rows: 1 } },
    { id: id(3), name: 'Done', group: 'closed', usage: { live: 4, rows: 5 } },
    { id: id(4), name: 'Blocked', group: 'active', usage: unused },
    { id: id(5), name: 'Canceled', group: 'closed', usage: { live: 0, rows: 1 } },
  ];

  it('[core:status-pure-rules] same name (ignoring case) and group keeps the id; the others leave with the target in the first of the group', () => {
    const plan = planReplacement(current, templateEntries('kanban', 'en'));
    expect(plan.entries.map((entry) => [entry.name, entry.color, entry.group, entry.keptId, entry.position])).toEqual([
      ['Backlog', 'gray', 'not_started', null, 'a0'],
      ['To do', 'brown', 'not_started', id(1), 'a1'],
      ['In progress', 'blue', 'active', id(2), 'a2'],
      ['In review', 'purple', 'active', null, 'a3'],
      ['Done', 'green', 'closed', id(3), 'a4'],
    ]);
    expect(plan.removed).toEqual([
      { id: id(4), targetIndex: null, live: 0 },
      { id: id(5), targetIndex: 4, live: 0 },
    ]);
  });

  it('[core:status-pure-rules] the same name in another group does not keep it; a group with a live task and no new status is status_mapping; only deleted ones go to the first not_started', () => {
    const video = planReplacement(current, templateEntries('video', 'pt-BR'));
    expect(video.entries.every((entry) => entry.keptId === null)).toBe(true);
    expect(video.removed.map((removed) => [removed.id, removed.targetIndex, removed.live])).toEqual([
      [id(1), 0, 2],
      [id(2), 1, 1],
      [id(3), 6, 4],
      [id(4), null, 0],
      [id(5), 6, 0],
    ]);
    const noActive = [
      { name: 'Idea', color: 'gray', group: 'not_started' },
      { name: 'Done', color: 'green', group: 'closed' },
    ] as const;
    expect(errorOf(() => planReplacement(current, noActive))).toEqual(invalid(['source'], 'status_mapping'));
    const onlyDeleted: CurrentStatus[] = [{ id: id(6), name: 'File', group: 'active', usage: { live: 0, rows: 3 } }];
    expect(planReplacement(onlyDeleted, noActive).removed).toEqual([{ id: id(6), targetIndex: 0, live: 0 }]);
  });

  it('[core:status-pure-rules] the new set needs not_started and closed and must fit the limit; the new name goes to NFC', () => {
    expect(errorOf(() => planReplacement(current, [{ name: 'Active only', color: 'blue', group: 'active' }]))).toEqual(invalid(['source'], 'last_in_group'));
    const crowded = [
      { name: 'Beginning', color: 'gray', group: 'not_started' },
      ...Array.from({ length: STATUSES_PER_LIST_MAX - 1 }, (_, index) => ({ name: `Stage ${String(index)}`, color: 'blue', group: 'active' }) as const),
      { name: 'End', color: 'green', group: 'closed' },
    ] as const;
    expect(errorOf(() => planReplacement([], crowded))).toEqual(invalid([], 'status_limit'));
    const decomposed = planReplacement([], [
      { name: 'Re\u0301sume\u0301', color: 'gray', group: 'not_started' },
      { name: 'End', color: 'green', group: 'closed' },
    ]);
    expect(decomposed.entries[0]?.name).toBe('R\u00e9sum\u00e9');
  });
});

describe('[core:status-template-locale] a template recognizes its statuses in the other language', () => {
  const status = (n: number, name: string, group: CurrentStatus['group']): CurrentStatus => ({ id: `status-${String(n)}`, name, group, usage: { live: 1, rows: 1 } });
  const keptOf = (rows: readonly CurrentStatus[], locale: 'en' | 'pt-BR') =>
    planReplacement(rows, templateEntries('default', locale)).entries.map((entry) => [entry.name, entry.keptId]);

  it('[core:status-template-locale] the name of the same entry in the other language keeps the id, ignoring case, both ways', () => {
    const portuguese = [status(1, 'PARA FAZER', 'not_started'), status(2, 'Em andamento', 'active'), status(3, 'Concluída', 'closed')];
    expect(keptOf(portuguese, 'en')).toEqual([['To do', 'status-1'], ['In progress', 'status-2'], ['Done', 'status-3']]);
    const english = [status(1, 'To do', 'not_started'), status(2, 'In progress', 'active'), status(3, 'Done', 'closed')];
    expect(keptOf(english, 'pt-BR')).toEqual([['Para fazer', 'status-1'], ['Em andamento', 'status-2'], ['Concluída', 'status-3']]);
  });

  it('[core:status-template-locale] with both names in the list, the one in the person language is kept and the other leaves', () => {
    const both = [status(1, 'Para fazer', 'not_started'), status(2, 'To do', 'not_started'), status(3, 'Em andamento', 'active'), status(4, 'Concluída', 'closed')];
    const english = planReplacement(both, templateEntries('default', 'en'));
    expect(english.entries[0]?.keptId).toBe('status-2');
    expect(english.removed).toEqual([{ id: 'status-1', targetIndex: 0, live: 1 }]);
    expect(planReplacement(both, templateEntries('default', 'pt-BR')).entries[0]?.keptId).toBe('status-1');
  });

  it('[core:status-template-locale] a name in the other language in another group, or of another entry, does not match', () => {
    const moved = [status(1, 'Para fazer', 'active'), status(2, 'Concluída', 'not_started'), status(3, 'Feito', 'closed')];
    expect(keptOf(moved, 'en').map(([, kept]) => kept)).toEqual([null, null, null]);
    const kanban = planReplacement([status(1, 'Para fazer', 'not_started'), status(2, 'Concluída', 'closed')], templateEntries('kanban', 'en'));
    expect(kanban.entries.map((entry) => entry.keptId)).toEqual([null, 'status-1', null, null, 'status-2']);
  });

  it('[core:status-template-locale] a copy from another list has no aliases: the other language does not match', () => {
    const rows = [status(1, 'Para fazer', 'not_started'), status(2, 'Concluída', 'closed')];
    const plan = planReplacement(rows, [
      { name: 'To do', color: 'gray', group: 'not_started' },
      { name: 'Done', color: 'green', group: 'closed' },
    ]);
    expect(plan.entries.map((entry) => entry.keptId)).toEqual([null, null]);
  });
});
