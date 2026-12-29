import { it, expect, describe } from 'vitest';
import { ConnectionPlace, HierarchyOutput, ListConnectionsOutput, OpenWorkPeriod } from '@physalis/contracts';

import { toConnection, toConnectionPlace, toConnections } from './connections';

const CONNECTION = '00000000-0000-4000-8000-0000000000a1';
const CLAUDE = '00000000-0000-4000-8000-0000000000f2';
const SPACE = '00000000-0000-4000-8000-0000000000b1';
const FOLDER = '00000000-0000-4000-8000-0000000000b2';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const ME_ID = '00000000-0000-4000-8000-0000000000e1';
const COLLEAGUE_ID = '00000000-0000-4000-8000-0000000000e2';
const GONE = '00000000-0000-4000-8000-0000000000c9';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [{ id: FOLDER, name: 'Home', folders: [], lists: [{ id: LIST, name: 'Renovation', openCount: 0, statuses: [], docs: [] }], docs: [] }],
      lists: [],
      docs: [],
    },
  ],
});

const OUTPUT = ListConnectionsOutput.parse({
  items: [
    {
      id: CONNECTION,
      name: 'Claude Code on the laptop',
      kind: 'token',
      client: null,
      agent: { id: CLAUDE, name: 'Claude Code on the laptop' },
      createdBy: { id: ME_ID, name: 'John' },
      scopes: ['tasks:write', 'attachments:write'],
      places: [
        { kind: 'list', id: LIST, path: ['Personal', 'Home', 'Renovation'] },
        { kind: 'space', id: GONE, path: ['Studies'] },
      ],
      createdAt: '2026-11-09T14:00:00.000Z',
      lastUsedAt: '2026-11-09T15:00:00.000Z',
      expiresAt: null,
      revokedAt: null,
      openPeriod: null,
    },
    {
      id: '00000000-0000-4000-8000-0000000000a2',
      name: 'Reading',
      kind: 'token',
      client: null,
      agent: { id: '00000000-0000-4000-8000-0000000000f3', name: 'Reading' },
      createdBy: { id: COLLEAGUE_ID, name: 'Coworker' },
      scopes: [],
      places: [{ kind: 'workspace', path: [] }],
      createdAt: '2026-11-01T14:00:00.000Z',
      lastUsedAt: null,
      expiresAt: '2026-12-01T14:00:00.000Z',
      revokedAt: '2026-11-05T09:00:00.000Z',
      openPeriod: null,
    },
  ],
});

describe('[web:connections] a connection as the screens show it', () => {
  it('[web:connections] the connection keeps the agent as agent, the permissions, the dates and the revocation', () => {
    const [first] = OUTPUT.items;
    if (!first) throw new Error('missing connection');
    expect(toConnection(first, HIERARCHY, ME_ID)).toMatchObject({
      kind: 'token',
      client: null,
      createdBy: { id: ME_ID, name: 'John', kind: 'human', isCurrentUser: true },
      openPeriod: null,
      id: CONNECTION,
      name: 'Claude Code on the laptop',
      agent: { id: CLAUDE, name: 'Claude Code on the laptop', kind: 'agent' },
      scopes: ['tasks:write', 'attachments:write'],
      createdAt: '2026-11-09T14:00:00.000Z',
      lastUsedAt: '2026-11-09T15:00:00.000Z',
      expiresAt: null,
      revokedAt: null,
    });
    expect(toConnections(OUTPUT, HIERARCHY, ME_ID).map((connection) => connection.revokedAt)).toEqual([null, '2026-11-05T09:00:00.000Z']);
  });

  it('[web:connections] an app authorized by OAuth keeps its kind and the app with its host', () => {
    const [first] = OUTPUT.items;
    if (!first) throw new Error('missing connection');
    const app = toConnection({ ...first, kind: 'oauth', client: { name: 'Claude Code', redirectHost: '127.0.0.1' } }, HIERARCHY, ME_ID);
    expect(app.kind).toBe('oauth');
    expect(app.client).toEqual({ name: 'Claude Code', redirectHost: '127.0.0.1' });
  });

  it('[web:connections] the period in progress comes along, with its start and last write', () => {
    const [first] = OUTPUT.items;
    if (!first) throw new Error('missing connection');
    const open = OpenWorkPeriod.parse({ id: '00000000-0000-4000-8000-000000000301', startedAt: '2026-11-09T14:00:00.000Z', lastWriteAt: '2026-11-09T14:20:00.000Z' });
    expect(toConnection({ ...first, openPeriod: open }, HIERARCHY, ME_ID).openPeriod).toEqual(open);
  });

  it('[web:work-periods-pages] the connection says who created it by the contract, with the "You" mark only for the person using the app, whoever that is', () => {
    const [mine, colleague] = OUTPUT.items;
    if (!mine || !colleague) throw new Error('missing connection');

    expect(toConnection(mine, HIERARCHY, ME_ID).createdBy).toEqual({ id: ME_ID, name: 'John', kind: 'human', isCurrentUser: true });
    expect(toConnection(mine, HIERARCHY, COLLEAGUE_ID).createdBy).toEqual({ id: ME_ID, name: 'John', kind: 'human' });
    expect(toConnection(colleague, HIERARCHY, ME_ID).createdBy).toEqual({ id: COLLEAGUE_ID, name: 'Coworker', kind: 'human' });
    expect(toConnection(mine, HIERARCHY, null).createdBy.isCurrentUser).toBeUndefined();
  });

  it('[web:connections] each place gets the path of the hierarchy, with the ids of every level; the whole workspace has none', () => {
    expect(toConnectionPlace(ConnectionPlace.parse({ kind: 'list', id: LIST, path: ['Personal', 'Home', 'Renovation'] }), HIERARCHY)).toEqual({
      target: { kind: 'list', id: LIST },
      path: [
        { id: SPACE, name: 'Personal', kind: 'space' },
        { id: FOLDER, name: 'Home', kind: 'folder' },
        { id: LIST, name: 'Renovation', kind: 'list' },
      ],
    });
    expect(toConnectionPlace(ConnectionPlace.parse({ kind: 'workspace', path: [] }), HIERARCHY)).toEqual({ target: { kind: 'workspace' }, path: [] });
  });

  it('[web:connections] a place the hierarchy does not have keeps the last name the API gave, or no path in a hidden "Local only" space', () => {
    expect(toConnectionPlace(ConnectionPlace.parse({ kind: 'space', id: GONE, path: ['Studies'] }), HIERARCHY)).toEqual({
      target: { kind: 'space', id: GONE },
      path: [{ id: GONE, name: 'Studies', kind: 'space' }],
    });
    expect(toConnectionPlace(ConnectionPlace.parse({ kind: 'folder', id: FOLDER, path: ['Personal', 'Home'] }), null).path).toEqual([{ id: FOLDER, name: 'Home', kind: 'folder' }]);
    expect(toConnectionPlace(ConnectionPlace.parse({ kind: 'space', id: GONE, path: [] }), HIERARCHY)).toEqual({ target: { kind: 'space', id: GONE }, path: [] });
  });
});
