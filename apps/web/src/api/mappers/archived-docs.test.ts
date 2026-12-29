import { it, expect, describe } from 'vitest';
import { ListArchivedDocsOutput, HierarchyOutput } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { toArchivedDocItems, toArchivedDocPages } from './archived-docs';
import type { DocContext } from './docs';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SPACE = id(1);
const FOLDER = id(2);
const LIST = id(10);
const GONE_FOLDER = id(18);
const ME = id(30);
const ANA = id(31);
const CODEX = id(32);

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Home',
      folders: [{ id: FOLDER, name: 'Construction', folders: [], lists: [{ id: LIST, name: 'Renovation', openCount: 0, statuses: [], docs: [] }], docs: [] }],
      lists: [],
      docs: [],
    },
  ],
});
const ACTORS = [
  { id: ME, kind: 'user', name: 'John Doe' },
  { id: ANA, kind: 'user', name: 'Ana' },
  { id: CODEX, kind: 'agent', name: 'Codex' },
] as const;
const CONTEXT: DocContext = { hierarchy: HIERARCHY, actors: actorDirectory(ACTORS, ME) };

const entry = (n: number, overrides: Record<string, unknown> = {}) => ({
  id: id(100 + n),
  ref: `DOC-${String(n)}`,
  title: `Doc ${String(n)}`,
  location: { kind: 'list', id: LIST },
  archivedAt: '2026-11-15T09:30:00.000Z',
  archivedByActorId: ME,
  ...overrides,
});
const page = (items: unknown[], nextCursor: string | null = null, total = items.length) => ListArchivedDocsOutput.parse({ items, nextCursor, total });

describe('[web-api:archived-docs-items] the list of archived docs', () => {

  it('[web-api:archived-docs-items] the item has the ref as id, the location through the hierarchy path and who archived it through the actors directory', () => {
    const items = toArchivedDocItems(
      page([
        entry(1, { archivedByActorId: ME }),
        entry(2, { location: { kind: 'folder', id: FOLDER }, archivedByActorId: CODEX, archivedAt: '2026-11-14T09:30:00.000Z' }),
        entry(3, { location: { kind: 'space', id: SPACE }, archivedByActorId: id(99) }),
        entry(4, { location: { kind: 'folder', id: GONE_FOLDER } }),
      ]),
      CONTEXT,
    );

    expect(items.map((item) => [item.id, item.title, item.location.map((segment) => segment.name), item.archivedAt])).toEqual([
      ['DOC-1', 'Doc 1', ['Home', 'Construction', 'Renovation'], '2026-11-15T09:30:00.000Z'],
      ['DOC-2', 'Doc 2', ['Home', 'Construction'], '2026-11-14T09:30:00.000Z'],
      ['DOC-3', 'Doc 3', ['Home'], '2026-11-15T09:30:00.000Z'],
      ['DOC-4', 'Doc 4', [], '2026-11-15T09:30:00.000Z'],
    ]);
    expect(items[0]?.location.map((segment) => segment.kind)).toEqual(['space', 'folder', 'list']);
    expect(items[0]?.archivedBy).toEqual({ id: ME, name: 'John Doe', kind: 'human', isCurrentUser: true });
    expect(items[1]?.archivedBy).toEqual({ id: CODEX, name: 'Codex', kind: 'agent' });
    expect(items[2]?.archivedBy).toEqual({ id: id(99), name: 'Unknown actor', kind: 'human' });
    expect(toArchivedDocItems(page([]), CONTEXT)).toEqual([]);
  });

  it('[web-api:archived-docs-items] the pages become one list, in the API order, with the total of the most recent page; the doc shifted between reads appears only once', () => {
    const data = toArchivedDocPages([page([entry(1), entry(2)], 'c2', 5), page([entry(2), entry(3)], null, 4)], CONTEXT);

    expect(data.items.map((item) => item.id)).toEqual(['DOC-1', 'DOC-2', 'DOC-3']);
    expect(data.total).toBe(4);
    expect(toArchivedDocPages([], CONTEXT)).toEqual({ items: [], total: 0 });
  });
});
