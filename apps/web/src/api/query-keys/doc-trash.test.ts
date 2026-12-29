import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { keysAffectedByLiveChange } from '../realtime/live-events';
import { archivedDocKeys } from './archived-docs';
import { queryKeys } from './index';
import { DOC_TRASH_INVALIDATIONS, trashKeys } from './trash';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

function seededClient() {
  const client = new QueryClient();
  const keys = {
    docList: queryKeys.docList(WS, null),
    doc: queryKeys.doc(WS, 'DOC-4'),
    hierarchy: queryKeys.hierarchy(WS),
    search: queryKeys.search(WS, { q: 'x' }),
    favorites: queryKeys.favorites(WS),
    archivedDocs: archivedDocKeys.list(WS, ''),
    trash: trashKeys.pages(WS),
    myWork: queryKeys.myWork(WS, '2026-11-27', '2026-11-22'),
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

describe('[web-api:doc-archive-trash-client] what each doc write of the Trash re-reads', () => {
  it('[web-api:doc-archive-trash-client] archiving, deleting and restoring from the Trash re-read the docs, the sidebar, the search, the favorites, the archived docs and the Trash', async () => {
    const expected = ['docList', 'doc', 'hierarchy', 'search', 'favorites', 'archivedDocs', 'trash'];
    expect(await invalidatedBy(DOC_TRASH_INVALIDATIONS.archive)).toEqual(expected);
    expect(await invalidatedBy(DOC_TRASH_INVALIDATIONS.delete)).toEqual(expected);
    expect(await invalidatedBy(DOC_TRASH_INVALIDATIONS.restoreFromTrash)).toEqual(expected);
  });

  it('[web-api:doc-archive-trash-client] deleting for good re-reads only the Trash, the docs and the search', async () => {
    expect(await invalidatedBy(DOC_TRASH_INVALIDATIONS.purge)).toEqual(['docList', 'doc', 'search', 'trash']);
  });

  it('[web-api:doc-archive-trash-client] the real-time notice of an activity (another tab archived or deleted a doc) re-reads the docs, the sidebar, the archived docs and the Trash', async () => {
    const { client, keys } = seededClient();
    for (const filters of keysAffectedByLiveChange(WS, 'activity')) await client.invalidateQueries({ ...filters, refetchType: 'none' });
    for (const name of ['docList', 'doc', 'hierarchy', 'archivedDocs', 'trash', 'search'] as const) {
      expect(client.getQueryState(keys[name])?.isInvalidated, name).toBe(true);
    }
    expect(client.getQueryState(keys.tokens)?.isInvalidated).toBe(false);
  });
});
