import { it, expect, describe } from 'vitest';
import { ListStatusesOutput, STATUS_TEMPLATES, HierarchyOutput } from '@physalis/contracts';

import { hierarchyIndex } from './hierarchy';
import { toListStatusItems, toStatusTemplates, toStatusListOptions } from './statuses';

const LIST = '00000000-0000-4000-8000-000000000201';
const OTHER_LIST = '00000000-0000-4000-8000-000000000202';
const STATUS = '00000000-0000-4000-8000-000000000301';
const TARGET = '00000000-0000-4000-8000-000000000302';

const SCRIPT = { id: STATUS, name: 'Script', color: 'purple', group: 'active', isDefault: true } as const;

describe('[web-api:status-adapter] the edges between the interface and the contract', () => {
  it('[web-api:status-adapter] the statuses with the usage reach the editor with the interface group (not-started with a hyphen), in the API order', () => {
    expect(
      toListStatusItems(
        ListStatusesOutput.parse({
          items: [
            { id: STATUS, name: 'Idea', color: 'gray', group: 'not_started', isDefault: true, taskCount: 9, archivedCount: 2 },
            { ...SCRIPT, taskCount: 0, archivedCount: 0 },
            { id: TARGET, name: 'Published', color: 'green', group: 'closed', isDefault: true, taskCount: 1, archivedCount: 0 },
          ],
        }).items,
      ),
    ).toEqual([
      { id: STATUS, name: 'Idea', color: 'gray', group: 'not-started', taskCount: 9, archivedCount: 2 },
      { id: STATUS, name: 'Script', color: 'purple', group: 'active', taskCount: 0, archivedCount: 0 },
      { id: TARGET, name: 'Published', color: 'green', group: 'closed', taskCount: 1, archivedCount: 0 },
    ]);
  });

  it('[web-api:status-adapter] the contract models arrive with the interface group, in the same order', () => {
    const templates = toStatusTemplates();
    expect(templates.map((template) => template.id)).toEqual(['default', 'video', 'kanban']);
    expect(templates.find((template) => template.id === 'video')?.statuses.map((status) => `${status.name}:${status.group}`)).toEqual([
      'Idea:not-started',
      'Script:active',
      'Recording:active',
      'Editing:active',
      'Review:active',
      'Scheduled:active',
      'Published:closed',
    ]);
    expect(templates.map((template) => template.statuses.length)).toEqual(STATUS_TEMPLATES.map((template) => template.statuses.length));
  });

  it('[web-api:status-adapter] the other lists to copy come from the hierarchy, without the list itself, with the location and the statuses of each one', () => {
    const SPACE = '00000000-0000-4000-8000-0000000000a1';
    const index = hierarchyIndex(
      HierarchyOutput.parse({
        spaces: [
          {
            id: SPACE,
            name: 'Personal',
            folders: [],
            lists: [
              { id: LIST, name: 'Channel', openCount: 0, statuses: [{ ...SCRIPT, isDefault: true }], docs: [] },
              { id: OTHER_LIST, name: 'Home', openCount: 0, statuses: [{ id: TARGET, name: 'Done', color: 'green', group: 'closed', isDefault: true }], docs: [] },
              { id: '00000000-0000-4000-8000-000000000203', name: 'Loose', openCount: 0, statuses: [], docs: [] },
            ],
            docs: [],
          },
        ],
      }),
    );

    expect(toStatusListOptions(index, LIST)).toEqual([
      { id: OTHER_LIST, name: 'Home', path: 'Personal › Home', statuses: [{ name: 'Done', color: 'green', group: 'closed' }] },
      { id: '00000000-0000-4000-8000-000000000203', name: 'Loose', path: 'Personal › Loose', statuses: [] },
    ]);
  });

  it('[web-api:status-adapter] the source list without color (a status the screen built without the palette) goes into the copy as gray', () => {
    const colorless = new Map([['l1', { id: 'l1', name: 'Loose', openCount: 0, path: [], location: 'Loose', statuses: [{ id: 's1', name: 'Queue', group: 'not-started' as const }], defaultStatus: {} }]]);

    expect(toStatusListOptions(colorless, LIST)).toEqual([{ id: 'l1', name: 'Loose', path: 'Loose', statuses: [{ name: 'Queue', color: 'gray', group: 'not-started' }] }]);
  });
});
