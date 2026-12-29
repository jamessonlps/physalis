import { it, expect, describe } from 'vitest';
import { QueryClient } from '@tanstack/react-query';

import { keysAffectedByLiveChange } from '../realtime/live-events';
import { queryKeys, keysAffectedByTaskWrite } from './index';
import { trashKeys, keysAffectedByTrashMove, TRASH_INVALIDATIONS, keysAffectedByTrashPurge } from './trash';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LIST = id(10);

function seededClient() {
  const client = new QueryClient();
  const keys = {
    list: queryKeys.list(WS, LIST),
    task: queryKeys.task(WS, 'TASK-1'),
    myWork: queryKeys.myWork(WS, '2026-11-21', '2026-11-08'),
    search: queryKeys.search(WS, { q: 'x' }),
    hierarchy: queryKeys.hierarchy(WS),
    favorites: queryKeys.favorites(WS),
    trash: trashKeys.pages(WS),
    notifications: queryKeys.notificationPages(WS),
    tokens: queryKeys.connections(WS),
  };
  for (const key of Object.values(keys)) client.setQueryData(key, 'datum');
  return { client, keys };
}

async function invalidatedBy(keysOf: (workspaceId: string) => (readonly unknown[])[]): Promise<string[]> {
  const { client, keys } = seededClient();
  for (const queryKey of keysOf(WS)) await client.invalidateQueries({ queryKey, refetchType: 'none' });
  return Object.entries(keys)
    .filter(([, key]) => client.getQueryState(key)?.isInvalidated === true)
    .map(([name]) => name);
}

describe('[web-api:trash-invalidates] what each "Trash" write re-reads', () => {
  it('[web-api:trash-invalidates] the "Trash" key sits under the workspace; another workspace is another key', () => {
    expect(trashKeys.pages(WS)).toEqual(['workspace', WS, 'trash', 'pages']);
    expect(trashKeys.pages(WS).slice(0, 3)).toEqual(trashKeys.all(WS));
    expect(trashKeys.all(WS).slice(0, 2)).toEqual(queryKeys.workspace(WS));
    expect(trashKeys.all(WS)).not.toEqual(trashKeys.all(id(999)));
  });

  it('[web-api:trash-invalidates] deleting and restoring re-read the lists and the "Board", the tasks, "My work", the search, the hierarchy (the counts), the favorites and the "Trash"', async () => {
    expect(keysAffectedByTrashMove(WS)).toEqual([...keysAffectedByTaskWrite(WS), trashKeys.all(WS)]);
    const expected = ['list', 'task', 'myWork', 'search', 'hierarchy', 'favorites', 'trash'];
    expect(await invalidatedBy(TRASH_INVALIDATIONS.delete)).toEqual(expected);
    expect(await invalidatedBy(TRASH_INVALIDATIONS.restore)).toEqual(expected);
    expect(expected).not.toContain('notifications');
    expect(expected).not.toContain('tokens');
  });

  it('[web-api:trash-invalidates] permanently deleting re-reads only the "Trash", the tasks by ref and the search (the task was no longer in the lists, in "My work" or in the hierarchy)', async () => {
    expect(keysAffectedByTrashPurge(WS)).toEqual([trashKeys.all(WS), queryKeys.tasks(WS), queryKeys.searches(WS)]);
    expect(await invalidatedBy(TRASH_INVALIDATIONS.purge)).toEqual(['task', 'search', 'trash']);
  });

  it('[web-api:trash-invalidates] the real-time notice of an activity (deleting, restoring, permanently deleting) also re-reads the "Trash" and the lists', async () => {
    const { client, keys } = seededClient();
    for (const filters of keysAffectedByLiveChange(WS, 'activity')) await client.invalidateQueries({ ...filters, refetchType: 'none' });
    for (const name of ['trash', 'list', 'myWork', 'hierarchy', 'search'] as const) {
      expect(client.getQueryState(keys[name])?.isInvalidated, name).toBe(true);
    }
  });
});
