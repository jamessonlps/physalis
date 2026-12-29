import { it, expect, describe } from 'vitest';

import { importKeys } from './imports';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';

describe('[web-api:import-adapter] the Obsidian import in the API', () => {
  it('[web-api:import-adapter] the query keys sit under the workspace, and the key of the most recent import sits under the key of all imports', () => {
    expect(importKeys.all(WS)).toEqual(['workspace', WS, 'imports']);
    expect(importKeys.latest(WS)).toEqual(['workspace', WS, 'imports', 'latest']);
    expect(importKeys.latest(WS).slice(0, 3)).toEqual(importKeys.all(WS));
  });
});
