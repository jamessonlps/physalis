import type { Actor } from '@physalis/ui';
import { describe, expect, it } from 'vitest';

import { DocVersionListItem } from '@physalis/contracts';

import { toDocVersionEntry } from '../../api/mappers/doc-versions';
import { blocksOf, detailOf, entriesOf, passageBetween, restoreIn } from './doc-versions-sim';
import { seedVersions } from './seed/doc-versions';

const actors: Record<string, Actor> = { you: { id: 'you', name: 'John', kind: 'human', isCurrentUser: true }, codex: { id: 'codex', name: 'Codex', kind: 'agent' } };
const actorOf = (id: string): Actor => actors[id] ?? { id, name: '?', kind: 'human' };
const DOC = { contentMd: 'A.\n\nB.\n\nC.', createdBy: 'you', createdAt: '2026-10-25T16:02:00-03:00', updatedBy: 'codex', updatedAt: '2026-10-27T11:05:00-03:00' };

describe('[web:doc-versions-mock] the simulated version history', () => {
  it('[web:doc-versions-mock] the seed: the first version kept and the agent text, newest first with their phrases', () => {
    const versions = seedVersions(DOC, true);
    expect(entriesOf(versions, actorOf).map((entry) => [entry.id, entry.source, entry.label, entry.current, entry.changes])).toEqual([
      ['v-2', 'mcp', 'Agent Codex via MCP', true, { added: 1, removed: 0, changed: 0 }],
      ['v-1', 'baseline', 'First saved version', false, { added: 2, removed: 0, changed: 0 }],
    ]);
    expect(seedVersions({ ...DOC, contentMd: 'Only.' }, false).map((version) => version.id)).toEqual(['v-1']);
    expect(seedVersions(DOC, false)[1]?.source).toBe('editor');
  });

  it('[web:doc-versions-mock] the blocks and the passage between two texts', () => {
    expect(blocksOf('A.\n\n\n B. \n\n')).toEqual(['A.', 'B.']);
    expect(passageBetween(['A.', 'B.'], ['A.', 'B.'])).toBeNull();
    expect(passageBetween(['A.', 'B.', 'C.'], ['A.', 'X.', 'C.'])).toEqual({ start: 1, before: ['B.'], after: ['X.'] });
  });

  it('[web:doc-versions-mock] the comparison with the previous version and with the current text', () => {
    const versions = seedVersions(DOC, true);
    expect(detailOf(versions, 'v-2', 'previous', actorOf)?.hunks).toEqual([{ id: 'p:2', kind: 'added', before: [], after: [{ id: 'b2', markdown: 'C.' }] }]);
    expect(detailOf(versions, 'v-1', 'previous', actorOf)?.comparedWith).toBeNull();
    expect(detailOf(versions, 'v-1', 'current', actorOf)?.hunks.map((hunk) => [hunk.id, hunk.kind])).toEqual([['c:2', 'added']]);
    expect(detailOf(versions, 'v-2', 'current', actorOf)?.hunks).toEqual([]);
    expect(detailOf(versions, 'v-9', 'current', actorOf)).toBeNull();
  });

  it('[web:doc-versions-mock] restore whole and by passage, and the refusals', () => {
    const versions = seedVersions({ ...DOC, contentMd: 'A.\n\nX.\n\nC.' }, true);
    const author = { actorId: 'you', now: '2026-10-27T14:30:00-03:00' };
    const whole = restoreIn(versions, { versionId: 'v-1', baseVersionId: 'v-2' }, author);
    expect(whole.outcome).toEqual({ kind: 'restored', versionId: 'v-3', previousVersionId: 'v-2' });
    expect(whole.contentMd).toBe('A.\n\nX.');
    expect(entriesOf(whole.versions, actorOf)[0]).toMatchObject({ source: 'restore', label: 'Restored the version from Oct 25, 2026 at 4:02 PM', current: true });

    const longer = seedVersions({ ...DOC, contentMd: 'A.\n\nX.\n\nC.\n\nD.' }, true);
    const passage = detailOf(longer, 'v-1', 'current', actorOf)?.hunks[0]?.id ?? '';
    expect(restoreIn(longer, { versionId: 'v-1', baseVersionId: 'v-2', hunks: [passage] }, author).contentMd).toBe('A.\n\nX.\n\nC.');
    expect(restoreIn(longer, { versionId: 'v-1', baseVersionId: 'v-2', hunks: ['c:9'] }, author).outcome).toEqual({ kind: 'refused', reason: 'changed_after' });
    expect(restoreIn(versions, { versionId: 'v-1', baseVersionId: 'v-1' }, author).outcome).toEqual({ kind: 'refused', reason: 'doc_changed' });
    expect(restoreIn(versions, { versionId: 'v-2', baseVersionId: 'v-2' }, author).outcome).toEqual({ kind: 'unchanged' });
    expect(restoreIn(versions, { versionId: 'v-9', baseVersionId: 'v-2' }, author).outcome).toEqual({ kind: 'refused', reason: 'doc_not_found' });
    expect(restoreIn([], { versionId: 'v-1', baseVersionId: 'v-1' }, author).contentMd).toBeNull();
  });

  it('[web:doc-versions-mock] the same version passed through the presenters in the two modes gives the same phrase', () => {
    const restored = restoreIn(seedVersions(DOC, true), { versionId: 'v-1', baseVersionId: 'v-2' }, { actorId: 'you', now: '2026-10-27T14:30:00-03:00' });
    const mock = entriesOf(restored.versions, actorOf)[0];
    const api = toDocVersionEntry(
      DocVersionListItem.parse({
        id: '019a0000-0000-7000-8000-000000009201',
        seq: 3,
        via: 'restore',
        authors: [{ id: '019a0000-0000-7000-8000-000000009202', name: 'John', kind: 'user' }],
        createdAt: '2026-10-27T17:30:00.000Z',
        updatedAt: '2026-10-27T17:30:00.000Z',
        summary: { added: 0, removed: 1, changed: 0 },
        origin: { kind: 'restore', versionId: '019a0000-0000-7000-8000-000000009203', seq: 1, createdAt: '2026-10-25T19:02:00.000Z' },
        current: true,
      }),
      null,
    );
    expect(mock?.label).toBe(api.label);
    expect(api.label).toBe('Restored the version from Oct 25, 2026 at 4:02 PM');
  });
});
