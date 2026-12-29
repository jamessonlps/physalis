import { MeResponse } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import {
  PRESENCE_FIELD,
  PRESENCE_ID_MAX,
  PRESENCE_NAME_MAX,
  PRESENCE_UNNAMED,
  peersFromAwareness,
  presenceIdentityOf,
  publishedIdentity,
  samePeers,
} from './collab-presence';

const OWN = 10;
const USER_ID = '0b7a3f1e-3c1d-4f7a-9a52-1c2d3e4f5a6b';
const EMAIL = 'dev@physalis.local';
const ACTOR_ID = '3d1f2a4b-5c6d-4e7f-8a9b-0c1d2e3f4a5b';

function meWith(actorName: string | null): MeResponse {
  return MeResponse.parse({
    user: { id: USER_ID, email: EMAIL, timezone: 'America/Sao_Paulo', locale: 'en' },
    workspaces: [{ id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', name: 'Personal', role: 'owner', actor: actorName === null ? null : { id: ACTOR_ID, name: actorName } }],
  });
}

describe('[web-api:tab-presence] the identity and the other tabs', () => {
  it('[web-api:tab-presence] the identity published is the id and the name of the person’s actor in the active workspace, with the name trimmed; an unfit actor publishes nothing', () => {
    expect(PRESENCE_FIELD).toBe('user');
    expect(publishedIdentity(meWith('  John  '))).toEqual({ id: ACTOR_ID, name: 'John' });
    expect(Object.keys(publishedIdentity(meWith('John')) ?? {})).toEqual(['id', 'name']);
    expect(publishedIdentity(meWith('   '))).toBeNull();
  });

  it('[web-api:tab-presence] with no actor in the active workspace (or no workspace), the presence publishes the user’s id and the fixed text, never the e-mail', () => {
    expect(PRESENCE_UNNAMED).toBe('No name');
    for (const me of [meWith(null), MeResponse.parse({ ...meWith(null), workspaces: [] })]) {
      const identity = publishedIdentity(me);
      expect(identity).toEqual({ id: USER_ID, name: 'No name' });
      expect(JSON.stringify(identity)).not.toContain(EMAIL);
    }
  });

  it('[web-api:tab-presence] valid and invalid states: no user, wrong types, empty id or name, too long, or with control characters', () => {
    expect(presenceIdentityOf({ id: 'u-ana', name: 'Ana' })).toEqual({ id: 'u-ana', name: 'Ana' });
    expect(presenceIdentityOf({ id: 'u-ana', name: 'A'.repeat(PRESENCE_NAME_MAX) })).toEqual({ id: 'u-ana', name: 'A'.repeat(PRESENCE_NAME_MAX) });
    expect(presenceIdentityOf({ id: 'u'.repeat(PRESENCE_ID_MAX), name: 'Ana' })).not.toBeNull();
    for (const invalid of [
      undefined,
      null,
      'Ana',
      {},
      { id: 'u-ana' },
      { name: 'Ana' },
      { id: 7, name: 'Ana' },
      { id: 'u-ana', name: 7 },
      { id: '', name: 'Ana' },
      { id: 'u-ana', name: '' },
      { id: 'u-ana', name: ' \t ' },
      { id: 'u-ana', name: 'A'.repeat(PRESENCE_NAME_MAX + 1) },
      { id: 'u'.repeat(PRESENCE_ID_MAX + 1), name: 'Ana' },
      { id: 'u-ana', name: 'Ana\u0007' },
      { id: 'u-ana', name: 'Ana\nSouza' },
      { id: 'u-\u0000ana', name: 'Ana' },
    ]) {
      expect(presenceIdentityOf(invalid)).toBeNull();
    }
  });

  it('[web-api:tab-presence] ignores this tab itself and the states with no valid identity; joins the tabs of the same person and marks "self"', () => {
    const peers = peersFromAwareness(
      [
        { clientId: OWN, user: { id: 'u-eu', name: 'John' } },
        { clientId: 1 },
        { clientId: 2, user: { id: 'u-bruno', name: 'Bruno' } },
        { clientId: 3, user: { id: 'u-ana', name: ' Ana ' } },
        { clientId: 4, user: { id: 'u-ana', name: 'Ana (another tab)' } },
        { clientId: 5, user: { id: 'u-eu', name: 'John' } },
        { clientId: 6, user: { id: 'u-eu', name: 'John' } },
        { clientId: 7, user: { id: 'u-bad', name: 'x'.repeat(PRESENCE_NAME_MAX + 1) } },
        { clientId: 8, user: 'Carla' },
      ],
      OWN,
      'u-eu',
    );
    expect(peers).toEqual([
      { id: 'u-ana', name: 'Ana', self: false },
      { id: 'u-bruno', name: 'Bruno', self: false },
      { id: 'u-eu', name: 'John', self: true },
    ]);
    expect(peersFromAwareness([{ clientId: OWN, user: { id: 'u-eu', name: 'John' } }], OWN, 'u-eu')).toEqual([]);
    expect(peersFromAwareness([{ clientId: 5, user: { id: 'u-eu', name: 'John' } }], OWN, null)).toEqual([{ id: 'u-eu', name: 'John', self: false }]);
  });

  it('[web-api:tab-presence] the order is stable: by name and, with the same name, by id, whatever order they arrive in', () => {
    const z = { clientId: 1, user: { id: 'u-z', name: 'Ana' } };
    const a = { clientId: 2, user: { id: 'u-a', name: 'ana' } };
    const m = { clientId: 3, user: { id: 'u-m', name: 'Ána' } };
    const expected = ['u-a', 'u-m', 'u-z'];
    expect(peersFromAwareness([z, a, m], OWN, null).map((peer) => peer.id)).toEqual(expected);
    expect(peersFromAwareness([m, z, a], OWN, null).map((peer) => peer.id)).toEqual(expected);
    expect(peersFromAwareness([a, m, z], OWN, null).map((peer) => peer.id)).toEqual(expected);
  });

  it('[web-api:tab-presence] samePeers compares the tabs one by one', () => {
    const ana = { id: 'u-ana', name: 'Ana', self: false };
    expect(samePeers([], [])).toBe(true);
    expect(samePeers([ana], [{ ...ana }])).toBe(true);
    expect(samePeers([ana], [])).toBe(false);
    expect(samePeers([ana], [{ ...ana, id: 'u-another' }])).toBe(false);
    expect(samePeers([ana], [{ ...ana, name: 'Ana Souza' }])).toBe(false);
    expect(samePeers([ana], [{ ...ana, self: true }])).toBe(false);
  });
});
