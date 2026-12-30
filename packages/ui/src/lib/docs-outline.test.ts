import { describe, expect, it } from 'vitest';

import {
  DOCS_PER_GROUP,
  docsWithin,
  folderGroupKeys,
  foldersWithoutDocs,
  groupDocs,
  hiddenDocCount,
  highlightMatches,
  isGroupOpen,
  latestDoc,
  matchedPassage,
  withFoldersCollapsed,
  withFoldersOpen,
  withoutEmptyGroups,
} from './docs-outline.ts';
import type { DocSummary, PathSegment, SpaceNode } from './domain.ts';

const work: PathSegment = { id: 'work', name: 'Work', kind: 'space' };
const intake: PathSegment = { id: 'intake', name: 'Intake', kind: 'folder' };
const documents: PathSegment = { id: 'documents', name: 'Documents', kind: 'folder' };
const tasks: PathSegment = { id: 'tasks', name: 'Tasks', kind: 'list' };

const spaces: SpaceNode[] = [
  {
    id: 'work',
    name: 'Work',
    folders: [
      {
        id: 'intake',
        name: 'Intake',
        folders: [{ id: 'documents', name: 'Documents', lists: [] }],
        lists: [{ id: 'tasks', name: 'Tasks', openCount: 3 }],
      },
      { id: 'videos', name: 'Videos', lists: [] },
    ],
    lists: [],
  },
  { id: 'journal', name: 'Journal', folders: [], lists: [] },
];

function doc(id: string, location: PathSegment[], updatedAt: string): DocSummary {
  return {
    id,
    title: id,
    location,
    excerpt: '',
    updatedAt,
    updatedBy: { id: 'you', name: 'You', kind: 'human' },
    editors: [],
    source: null,
    wordCount: 0,
  };
}

const docs = [
  doc('loose', [work], '2026-10-20T10:00:00Z'),
  doc('older', [work, intake, documents], '2026-10-21T10:00:00Z'),
  doc('newer', [work, intake, documents], '2026-10-22T10:00:00Z'),
  doc('in-list', [work, intake, tasks], '2026-10-23T10:00:00Z'),
];

const ids = (items: readonly DocSummary[]) => items.map(({ id }) => id);

describe('[ui:docs-outline] the docs grouped by space and folder', () => {
  it('[ui:docs-outline] each doc lands in its own place, newest first, and the totals add up to the space', () => {
    const [space, journal] = groupDocs(spaces, docs);
    const folder = space?.groups[0];

    expect(space).toMatchObject({ key: 'space:work', name: 'Work', kind: 'space', total: 4 });
    expect(ids(space?.docs ?? [])).toEqual(['loose']);
    expect(folder).toMatchObject({ key: 'folder:intake', docs: [], total: 3 });
    expect(folder?.groups.map(({ key, docs: own }) => [key, ids(own)])).toEqual([
      ['folder:documents', ['newer', 'older']],
      ['list:tasks', ['in-list']],
    ]);
    expect(journal).toMatchObject({ key: 'space:journal', total: 0 });
  });

  it('[ui:docs-outline] a space, a folder and a list with the same id are different places', () => {
    const same: SpaceNode[] = [{ id: 'x', name: 'X', folders: [{ id: 'x', name: 'X', lists: [{ id: 'x', name: 'X', openCount: 0 }] }], lists: [] }];
    const [space] = groupDocs(same, [doc('only', [{ id: 'x', name: 'X', kind: 'folder' }], '2026-10-20T10:00:00Z')]);

    expect(space?.docs).toEqual([]);
    expect(ids(space?.groups[0]?.docs ?? [])).toEqual(['only']);
    expect(space?.groups[0]?.groups[0]?.total).toBe(0);
  });

  it('[ui:docs-outline] during a search only the places with docs remain', () => {
    const [space, ...others] = withoutEmptyGroups(groupDocs(spaces, docs.slice(1, 2)));

    expect(others).toEqual([]);
    expect(space?.groups.map(({ key }) => key)).toEqual(['folder:intake']);
    expect(space?.groups[0]?.groups.map(({ key }) => key)).toEqual(['folder:documents']);
  });

  it('[ui:docs-outline] collapsing the folders covers every folder and list and leaves the spaces open', () => {
    expect(folderGroupKeys(groupDocs(spaces, docs))).toEqual(['folder:intake', 'folder:documents', 'list:tasks', 'folder:videos']);
  });

  it('[ui:docs-outline] a folder without docs is named once, by its path, and a list never is', () => {
    const [space] = groupDocs(spaces, docs.slice(3));
    const [bare] = groupDocs(spaces, []);

    expect(foldersWithoutDocs(space?.groups ?? [])).toEqual([
      { id: 'documents', path: ['Intake', 'Documents'] },
      { id: 'videos', path: ['Videos'] },
    ]);
    expect(foldersWithoutDocs(bare?.groups ?? []).map(({ id }) => id)).toEqual(['intake', 'videos']);
  });

  it('[ui:docs-outline] a collapsed group knows all its docs and the last one changed', () => {
    const [space, journal] = groupDocs(spaces, docs);

    expect(space && ids(docsWithin(space))).toEqual(['loose', 'newer', 'older', 'in-list']);
    expect(space && latestDoc(docsWithin(space))?.id).toBe('in-list');
    expect(journal && latestDoc(docsWithin(journal))).toBeNull();
  });
});

describe('[ui:docs-outline-open] what starts open and what a click changes', () => {
  const groups = groupDocs(spaces, docs);
  const everyGroup = (items: typeof groups): typeof groups => items.flatMap((group) => [group, ...everyGroup(group.groups)]);
  const openKeys = (searching: boolean, toggled: ReadonlySet<string>) =>
    everyGroup(groups).filter((group) => isGroupOpen(group, searching, toggled)).map(({ key }) => key);
  const all = ['space:work', 'folder:intake', 'folder:documents', 'list:tasks', 'folder:videos', 'space:journal'];

  it('[ui:docs-outline-open] the spaces start open and the folders, subfolders and lists start collapsed', () => {
    expect(openKeys(false, new Set())).toEqual(['space:work', 'space:journal']);
    expect(openKeys(false, new Set(['folder:intake', 'space:journal']))).toEqual(['space:work', 'folder:intake']);
  });

  it('[ui:docs-outline-open] during a search everything starts open, so that no match is out of sight', () => {
    expect(openKeys(true, new Set())).toEqual(all);
    expect(openKeys(true, new Set(['folder:documents']))).toEqual(all.filter((key) => key !== 'folder:documents'));
  });

  it('[ui:docs-outline-open] "Expand all" opens every group, also a collapsed space', () => {
    for (const searching of [false, true]) expect(openKeys(searching, withFoldersOpen(groups, searching))).toEqual(all);
  });

  it('[ui:docs-outline-open] "Collapse folders" leaves only the spaces that were open', () => {
    for (const searching of [false, true]) {
      expect(openKeys(searching, withFoldersCollapsed(groups, searching, new Set(['folder:intake'])))).toEqual(['space:work', 'space:journal']);
      expect(openKeys(searching, withFoldersCollapsed(groups, searching, new Set(['space:journal'])))).toEqual(['space:work']);
    }
  });
});

describe('[ui:docs-outline-limit] how many docs a group shows at first', () => {
  it('[ui:docs-outline-limit] hides what goes over the limit, and never hides a single doc behind a row of the same height', () => {
    expect([0, DOCS_PER_GROUP, DOCS_PER_GROUP + 1, DOCS_PER_GROUP + 2, 200].map(hiddenDocCount)).toEqual([0, 0, 0, 2, 195]);
  });
});

describe('[ui:docs-outline-search] what the search marks', () => {
  it('[ui:docs-outline-search] marks every term, without case or accents, and keeps the original text', () => {
    expect(highlightMatches('Validação com Produto', 'PRODUTO validacao')).toEqual([
      { text: 'Validação', match: true },
      { text: ' com ', match: false },
      { text: 'Produto', match: true },
    ]);
    const decomposed = 'Validação'.normalize('NFD');
    expect(highlightMatches(`${decomposed} 👍 ok`, 'validacao ok')).toEqual([
      { text: decomposed, match: true },
      { text: ' 👍 ', match: false },
      { text: 'ok', match: true },
    ]);
  });

  it('[ui:docs-outline-search] terms that overlap become one mark, and symbols are plain text', () => {
    expect(highlightMatches('planning (v2)', 'plan lann (v2)')).toEqual([
      { text: 'plann', match: true },
      { text: 'ing ', match: false },
      { text: '(v2)', match: true },
    ]);
  });

  it('[ui:docs-outline-search] without a search or without a match, the text comes whole', () => {
    expect(highlightMatches('Reading queue', ' ')).toEqual([{ text: 'Reading queue', match: false }]);
    expect(highlightMatches('Reading queue', 'zzz')).toEqual([{ text: 'Reading queue', match: false }]);
    expect(highlightMatches('', 'zzz')).toEqual([]);
  });

  it('[ui:docs-outline-search] the passage only exists when the excerpt matches, and starts close to a match that is far away', () => {
    const excerpt = 'Timeline, root cause and the three actions that came out of the last review of the queue.';

    expect(matchedPassage(excerpt, 'zzz')).toBeNull();
    expect(matchedPassage(excerpt, 'root')?.[0]?.text).toBe('Timeline, ');
    const far = matchedPassage(excerpt, 'review');
    expect(far?.map(({ text }) => text).join('')).toBe('…and the three actions that came out of the last review of the queue.');
    expect(far?.filter(({ match }) => match)).toEqual([{ text: 'review', match: true }]);
    expect(matchedPassage(`${'a'.repeat(60)}review`, 'review')?.[0]?.text).toBe('…');
  });
});
