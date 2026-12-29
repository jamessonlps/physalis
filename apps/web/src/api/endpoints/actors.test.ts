import { it, expect, describe } from 'vitest';

import { createApiClient } from '../core/client';
import { fetchActors } from './actors';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const ME = '00000000-0000-4000-8000-0000000000f1';
const CODEX = '00000000-0000-4000-8000-0000000000f2';

describe('workspace actors', () => {
  it('reads people and agents from GET /actors, validated by the contract', async () => {
    const urls: string[] = [];
    const api = createApiClient({
      fetch: (input) => {
        urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              items: [
                { id: ME, kind: 'user', name: 'John Doe' },
                { id: CODEX, kind: 'agent', name: 'Codex' },
              ],
            }),
            { status: 200 },
          ),
        );
      },
    });

    const actors = await fetchActors(api, WS);

    expect(urls).toEqual([`/api/workspaces/${WS}/actors`]);
    expect(actors.items.map((actor) => actor.name)).toEqual(['John Doe', 'Codex']);
  });
});
