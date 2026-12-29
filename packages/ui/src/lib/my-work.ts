import type { WorkBlock, WorkBlockKey } from './domain.ts';

export const WORK_BLOCK_KEYS: readonly WorkBlockKey[] = ['overdue', 'week', 'done'];

export const WORK_COLLAPSED_DEFAULT: ReadonlySet<string> = new Set<string>(['done']);

export function workGroupKeys(blocks: readonly WorkBlock[]): string[] {
  return blocks.flatMap((block) =>
    block.spaces.flatMap((space) => [
      space.key,
      ...space.lists.flatMap((list) => [list.key, ...list.statusGroups.map((group) => group.key)]),
    ]),
  );
}

export function collapseAllGroups(collapsed: ReadonlySet<string>, blocks: readonly WorkBlock[]): ReadonlySet<string> {
  return new Set([...collapsed, ...workGroupKeys(blocks)]);
}

export function expandAllGroups(collapsed: ReadonlySet<string>, blocks: readonly WorkBlock[]): ReadonlySet<string> {
  const groups = new Set(workGroupKeys(blocks));
  return new Set([...collapsed].filter((key) => !groups.has(key)));
}

export function withCollapsed(collapsed: ReadonlySet<string>, key: string, isCollapsed: boolean): ReadonlySet<string> {
  const next = new Set(collapsed);
  if (isCollapsed) next.add(key);
  else next.delete(key);
  return next;
}
