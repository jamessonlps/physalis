import { describe, expect, it } from 'vitest';

import type { WorkBlock, WorkSpaceGroup } from './domain.ts';
import {
  WORK_COLLAPSED_DEFAULT,
  collapseAllGroups,
  expandAllGroups,
  withCollapsed,
  workGroupKeys,
} from './my-work.ts';

const status = { id: 's1', name: 'To do', group: 'not-started' as const };

function space(block: string, id: string): WorkSpaceGroup {
  return {
    key: `${block}/${id}`,
    name: id,
    count: 1,
    lists: [
      {
        key: `${block}/${id}/l1`,
        name: 'List',
        statuses: [status],
        count: 1,
        statusGroups: [{ key: `${block}/${id}/l1/s1`, status, tasks: [] }],
      },
    ],
  };
}

const week: WorkBlock = { spaces: [space('week', 'a'), space('week', 'b')], count: 2, total: 2 };
const done: WorkBlock = { spaces: [space('done', 'a')], count: 1, total: 1 };

describe('[ui:my-work-collapse] the collapsed levels of "My work"', () => {
  it('only the done block is collapsed by default', () => {
    expect([...WORK_COLLAPSED_DEFAULT]).toEqual(['done']);
  });

  it('lists the keys of the spaces, lists and statuses of every block, never the block keys', () => {
    expect(workGroupKeys([week, done])).toEqual([
      'week/a', 'week/a/l1', 'week/a/l1/s1',
      'week/b', 'week/b/l1', 'week/b/l1/s1',
      'done/a', 'done/a/l1', 'done/a/l1/s1',
    ]);
  });

  it('"Collapse everything" collapses every level and leaves the blocks as they are', () => {
    const next = collapseAllGroups(new Set(['overdue']), [week, done]);

    expect(next.has('overdue')).toBe(true);
    expect(next.has('week')).toBe(false);
    expect(next.has('done')).toBe(false);
    expect(workGroupKeys([week, done]).every((key) => next.has(key))).toBe(true);
  });

  it('"Expand everything" opens every level and neither opens nor closes the blocks', () => {
    const all = collapseAllGroups(new Set(['done', 'week']), [week, done]);

    const next = expandAllGroups(all, [week, done]);

    expect([...next].sort()).toEqual(['done', 'week']);
  });

  it('collapses and opens one key without changing the set it received', () => {
    const start = new Set(['done']);

    const collapsed = withCollapsed(start, 'week/a', true);
    const open = withCollapsed(collapsed, 'done', false);

    expect([...start]).toEqual(['done']);
    expect([...collapsed].sort()).toEqual(['done', 'week/a']);
    expect([...open]).toEqual(['week/a']);
  });
});
