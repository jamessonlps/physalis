import { CATEGORY_COLORS, findStatusTemplate, STATUS_GROUPS } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { DEFAULT_STATUSES, defaultStatuses } from './default-statuses.ts';

describe('default status of every list', () => {
  it('there are three, one per group, in group order and with increasing positions', () => {
    expect(DEFAULT_STATUSES.map((status) => status.group)).toEqual([...STATUS_GROUPS]);
    expect(DEFAULT_STATUSES.map((status) => status.name)).toEqual(['To do', 'In progress', 'Done']);
    const positions = DEFAULT_STATUSES.map((status) => status.position);
    expect([...positions].sort()).toEqual(positions);
    expect(new Set(positions).size).toBe(3);
  });

  it('each color is a palette key (gray, blue and green), they are the ones of the "Default" template, and the names have no edge spaces', () => {
    expect(DEFAULT_STATUSES.map((status) => status.color)).toEqual(['gray', 'blue', 'green']);
    expect(DEFAULT_STATUSES.map(({ name, color, group }) => ({ name, color, group }))).toEqual(findStatusTemplate('default')?.statuses);
    for (const status of DEFAULT_STATUSES) {
      expect(CATEGORY_COLORS).toContain(status.color);
      expect(status.name).toBe(status.name.trim());
      expect(status.name.length).toBeLessThanOrEqual(100);
    }
  });

  it('[core:default-statuses-locale] the English ones keep the colors, groups and positions', () => {
    const english = defaultStatuses('en');
    expect(english.map((status) => status.name)).toEqual(['To do', 'In progress', 'Done']);
    expect(english.map(({ color, group, position }) => ({ color, group, position }))).toEqual(
      DEFAULT_STATUSES.map(({ color, group, position }) => ({ color, group, position })),
    );
    expect(DEFAULT_STATUSES.map((status) => status.position)).toEqual(['a0', 'a1', 'a2']);
  });
});
