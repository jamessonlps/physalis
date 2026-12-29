import { it, expect, describe } from 'vitest';
import { DocOutput, HierarchyDoc, HierarchyOutput, DocSummary } from '@physalis/contracts';

import { actorDirectory } from './actors';
import { toDocSummary, toDocDetail, type DocContext } from './docs';
import { toSpaceNodes, toDocNodes, countDocs } from './hierarchy';

const SPACE = '00000000-0000-4000-8000-0000000000a1';
const FOLDER = '00000000-0000-4000-8000-0000000000b1';
const LIST = '00000000-0000-4000-8000-0000000000c1';
const DOC_A = '00000000-0000-4000-8000-0000000009a1';
const DOC_B = '00000000-0000-4000-8000-0000000009a2';
const DOC_C = '00000000-0000-4000-8000-0000000009a3';
const ME = '00000000-0000-4000-8000-0000000000f1';
const AGENT = '00000000-0000-4000-8000-0000000000f2';
const GONE = '00000000-0000-4000-8000-0000000000f9';

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: SPACE,
      name: 'Personal',
      folders: [
        {
          id: FOLDER,
          name: 'Home',
          folders: [],
          lists: [{ id: LIST, name: 'Renovation', openCount: 0, statuses: [], docs: [{ id: DOC_C, ref: 'DOC-3', title: 'Zebra from the list' }] }],
          docs: [{ id: DOC_B, ref: 'DOC-2', title: 'Album from the folder' }],
        },
      ],
      lists: [],
      docs: [
        { id: DOC_A, ref: 'DOC-1', title: 'Zeta from the space' },
        { id: '00000000-0000-4000-8000-0000000009a4', ref: 'DOC-4', title: 'Pineapple from the space' },
        { id: '00000000-0000-4000-8000-0000000009a5', ref: 'DOC-5', title: 'Tree from the space' },
      ],
    },
    { id: '00000000-0000-4000-8000-0000000000a2', name: 'Work', folders: [], lists: [], docs: [] },
  ],
});

const ACTORS = actorDirectory(
  [
    { id: ME, kind: 'user', name: 'John Doe' },
    { id: AGENT, kind: 'agent', name: 'Claude Code' },
  ],
  ME,
);
const CONTEXT: DocContext = { hierarchy: HIERARCHY, actors: ACTORS };

const summary = (fields: Record<string, unknown> = {}) =>
  DocSummary.parse({
  id: DOC_A,
  ref: 'DOC-1',
  title: 'Notes',
  location: { kind: 'folder', id: FOLDER },
  excerpt: 'Start of the text',
  wordCount: 3,
  revision: 2,
  updatedAt: '2026-11-15T12:00:00.000Z',
  updatedByActorId: AGENT,
  agentEditors: [],
  ...fields,
  });

describe('[web-api:docs] docs client', () => {

  it('[web-api:docs] the summary uses the ref as id, the location path through the hierarchy, who changed it through the actors directory, and the fields the API does not have yet stay empty', () => {
    const doc = toDocSummary(summary({ location: { kind: 'list', id: LIST } }), CONTEXT);

    expect(doc).toEqual({
      id: 'DOC-1',
      title: 'Notes',
      location: [
        { id: SPACE, name: 'Personal', kind: 'space' },
        { id: FOLDER, name: 'Home', kind: 'folder' },
        { id: LIST, name: 'Renovation', kind: 'list' },
      ],
      excerpt: 'Start of the text',
      updatedAt: '2026-11-15T12:00:00.000Z',
      updatedBy: { id: AGENT, name: 'Claude Code', kind: 'agent' },
      editors: [],
      source: null,
      wordCount: 3,
    });
  });

  it('[web-api:docs] the space and folder locations have the right path; a location that disappeared from the hierarchy gives an empty path, and without an author, "Unknown actor"', () => {
    const inSpace = toDocSummary(summary({ location: { kind: 'space', id: SPACE }, updatedByActorId: ME }), CONTEXT);
    const inFolder = toDocSummary(summary({ location: { kind: 'folder', id: FOLDER } }), CONTEXT);
    const orphan = toDocSummary(summary({ location: { kind: 'space', id: GONE }, updatedByActorId: null }), CONTEXT);

    expect(inSpace.location).toEqual([{ id: SPACE, name: 'Personal', kind: 'space' }]);
    expect(inSpace.updatedBy).toMatchObject({ id: ME, isCurrentUser: true });
    expect(inFolder.location.map((segment) => segment.kind)).toEqual(['space', 'folder']);
    expect(orphan.location).toEqual([]);
    expect(orphan.updatedBy.name).toBe('Unknown actor');
  });

  it('[web-api:docs] the open doc carries the text, the creator, and empty tags and attachments', () => {
    const detail = toDocDetail(
      DocOutput.parse({ ...summary(), contentMd: '# Notes', createdAt: '2026-11-15T11:00:00.000Z', createdByActorId: ME }),
      CONTEXT,
    );

    expect(detail).toMatchObject({
      id: 'DOC-1',
      contentMd: '# Notes',
      createdAt: '2026-11-15T11:00:00.000Z',
      createdBy: { id: ME, isCurrentUser: true },
      tags: [],
      attachments: [],
      source: null,
      editors: [],
    });
  });
});

describe('[web-api:docs-in-hierarchy] the docs in the sidebar', () => {
  it('[web-api:docs-in-hierarchy] the docs go into the space, folder and list nodes, with the ref as id, and the key disappears when the level has no docs', () => {
    const spaces = toSpaceNodes(HIERARCHY);

    expect(spaces[0]?.docs?.map((doc) => doc.id)).toEqual(['DOC-1', 'DOC-4', 'DOC-5']);
    expect(spaces[0]?.folders[0]?.docs).toEqual([{ id: 'DOC-2', title: 'Album from the folder' }]);
    expect(spaces[0]?.folders[0]?.lists[0]?.docs).toEqual([{ id: 'DOC-3', title: 'Zebra from the list' }]);
    expect(spaces[1]).toEqual({ id: '00000000-0000-4000-8000-0000000000a2', name: 'Work', folders: [], lists: [] });
    expect(spaces[1]).not.toHaveProperty('docs');
  });

  it('[web-api:docs-in-hierarchy] the docs of each level keep the server order (the manual order of the place), never the title order', () => {
    const doc = (id: string, ref: string, title: string) => HierarchyDoc.parse({ id, ref, title });
    const nodes = toDocNodes([doc(DOC_A, 'DOC-1', 'zeta'), doc(DOC_B, 'DOC-2', 'Tree'), doc(DOC_C, 'DOC-3', 'Pineapple'), doc(GONE, 'DOC-4', 'wonderful')]);

    expect(nodes.docs.map((doc) => doc.title)).toEqual(['zeta', 'Tree', 'Pineapple', 'wonderful']);
    expect(toDocNodes([])).toEqual({});
  });

  it('[web-api:docs-in-hierarchy] the "Docs" count comes from the hierarchy docs, at the three levels', () => {
    expect(countDocs(HIERARCHY)).toBe(5);
    expect(countDocs({ spaces: [] })).toBe(0);
    expect(countDocs(HierarchyOutput.parse({ spaces: [{ id: SPACE, name: 'Empty', folders: [], lists: [], docs: [] }] }))).toBe(0);
  });
});

describe('[web-api:docs-agent-editing] the API "agent editing" notice becomes the screen editors', () => {
  const OTHER_AGENT = '00000000-0000-4000-8000-0000000000f3';
  const editing = [
    { actorId: OTHER_AGENT, since: '2026-11-15T11:58:00.000Z' },
    { actorId: AGENT, since: '2026-11-15T11:59:30.000Z' },
  ];

  it('[web-api:docs-agent-editing] in the summary, each agent editing becomes an editor with the directory actor and the since, in the API order', () => {
    const doc = toDocSummary(summary({ agentEditors: editing }), CONTEXT);

    expect(doc.editors).toEqual([
      { actor: { id: OTHER_AGENT, name: 'Unknown actor', kind: 'agent' }, since: '2026-11-15T11:58:00.000Z' },
      { actor: { id: AGENT, name: 'Claude Code', kind: 'agent' }, since: '2026-11-15T11:59:30.000Z' },
    ]);
    expect(toDocSummary(summary(), CONTEXT).editors).toEqual([]);
  });

  it('[web-api:docs-agent-editing] in the open doc, the editors come from the same API list, in its order', () => {
    const detail = toDocDetail(
      DocOutput.parse({
        ...summary({ agentEditors: [...editing].reverse() }),
        contentMd: '# Notes',
        createdAt: '2026-11-15T11:00:00.000Z',
        createdByActorId: ME,
      }),
      CONTEXT,
    );

    expect(detail.editors.map((editor) => [editor.actor.id, editor.since])).toEqual([
      [AGENT, '2026-11-15T11:59:30.000Z'],
      [OTHER_AGENT, '2026-11-15T11:58:00.000Z'],
    ]);
  });
});
