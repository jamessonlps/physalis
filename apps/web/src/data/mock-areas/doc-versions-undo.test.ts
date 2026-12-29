import type { Actor } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { entriesOf } from './doc-versions-sim';
import { SEED_UNDONE_TEXT, seedVersions } from './seed/doc-versions';

const actors: Record<string, Actor> = { you: { id: 'you', name: 'John', kind: 'human', isCurrentUser: true }, claude: { id: 'claude', name: 'Claude Code', kind: 'agent' } };
const actorOf = (id: string): Actor => actors[id] ?? { id, name: '?', kind: 'human' };
const DOC = { contentMd: 'A.\n\nB.\n\nC.', createdBy: 'you', createdAt: '2026-10-25T16:02:00-03:00', updatedBy: 'claude', updatedAt: '2026-10-27T11:05:00-03:00' };

describe('[web:undo-version-mock] the session undo in the simulated history', () => {
  it('[web:undo-version-mock] the seed with an undone session: the text of the session, then the version that undid it, the current one', () => {
    const versions = seedVersions(DOC, true, { name: 'Review of decisions', agentId: 'claude' });
    expect(versions.map((version) => [version.id, version.source])).toEqual([
      ['v-1', 'baseline'],
      ['v-2', 'mcp'],
      ['v-3', 'mcp'],
      ['v-4', 'undo'],
    ]);
    expect(versions[2]?.contentMd).toBe(`A.\n\nB.\n\nC.\n\n${SEED_UNDONE_TEXT}`);
    expect(versions[3]?.contentMd).toBe(DOC.contentMd);
  });

  it('[web:undo-version-mock] the list shows "Undid the work period of <name>" by the person, with what it removed', () => {
    const entries = entriesOf(seedVersions(DOC, true, { name: 'Review of decisions', agentId: 'claude' }), actorOf);
    expect(entries[0]).toMatchObject({ id: 'v-4', source: 'undo', label: 'Undid the work period of Review of decisions', current: true, changes: { added: 0, removed: 1, changed: 0 } });
    expect(entries[1]).toMatchObject({ id: 'v-3', label: 'Agent Claude Code via MCP' });
  });

  it('[web:undo-version-mock] without an undone session the seed stays as it was', () => {
    expect(seedVersions(DOC, true).map((version) => version.source)).toEqual(['baseline', 'mcp']);
    expect(seedVersions(DOC, true, null).map((version) => version.source)).toEqual(['baseline', 'mcp']);
  });
});
