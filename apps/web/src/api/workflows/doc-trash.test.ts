import { HierarchyOutput } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';

import { docWriteRollsBack, hierarchyWithoutDoc } from './doc-trash';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const doc = (n: number) => ({ id: id(200 + n), ref: `DOC-${String(n)}`, title: `Doc ${String(n)}` });
const list = (n: number, docs: ReturnType<typeof doc>[]) => ({ id: id(10 + n), name: `List ${String(n)}`, openCount: 0, statuses: [], docs });

const HIERARCHY = HierarchyOutput.parse({
  spaces: [
    {
      id: id(1),
      name: 'Home',
      docs: [doc(1), doc(2)],
      folders: [{ id: id(2), name: 'Construction', docs: [doc(3)], folders: [], lists: [list(1, [doc(4)])] }],
      lists: [list(2, [doc(5)])],
    },
  ],
});

const refsOf = (hierarchy: HierarchyOutput) =>
  hierarchy.spaces.flatMap((space) => [
    ...space.docs,
    ...space.folders.flatMap((folder) => [...folder.docs, ...folder.lists.flatMap((item) => item.docs)]),
    ...space.lists.flatMap((item) => item.docs),
  ]).map((item) => item.ref);

describe('[web-api:doc-archive-trash-client] the sidebar optimism', () => {
  it('[web-api:doc-archive-trash-client] the doc leaves the hierarchy wherever it sits (space, folder or list, ignoring case) and the rest stays', () => {
    expect(refsOf(hierarchyWithoutDoc(HIERARCHY, 'DOC-2'))).toEqual(['DOC-1', 'DOC-3', 'DOC-4', 'DOC-5']);
    expect(refsOf(hierarchyWithoutDoc(HIERARCHY, 'doc-3'))).toEqual(['DOC-1', 'DOC-2', 'DOC-4', 'DOC-5']);
    expect(refsOf(hierarchyWithoutDoc(HIERARCHY, 'DOC-4'))).toEqual(['DOC-1', 'DOC-2', 'DOC-3', 'DOC-5']);
    expect(refsOf(hierarchyWithoutDoc(HIERARCHY, 'DOC-5'))).toEqual(['DOC-1', 'DOC-2', 'DOC-3', 'DOC-4']);
    expect(hierarchyWithoutDoc(HIERARCHY, 'DOC-9')).toEqual(HIERARCHY);
  });

  it('[web-api:subfolders] the doc leaves a folder at any level, and the folders around it stay', () => {
    const nested = HierarchyOutput.parse({
      spaces: [
        {
          id: id(1),
          name: 'Home',
          docs: [],
          folders: [
            {
              id: id(2),
              name: 'Construction',
              docs: [],
              folders: [{ id: id(3), name: 'Kitchen', docs: [doc(6)], folders: [{ id: id(4), name: 'Cabinets', docs: [], folders: [], lists: [list(3, [doc(7)])] }], lists: [] }],
              lists: [],
            },
          ],
          lists: [],
        },
      ],
    });
    const kitchen = (hierarchy: HierarchyOutput) => hierarchy.spaces[0]?.folders[0]?.folders[0];

    expect(kitchen(hierarchyWithoutDoc(nested, 'DOC-6'))?.docs).toEqual([]);
    expect(kitchen(hierarchyWithoutDoc(nested, 'doc-7'))?.folders[0]?.lists[0]?.docs).toEqual([]);
    expect(kitchen(hierarchyWithoutDoc(nested, 'DOC-7'))?.docs.map((item) => item.ref)).toEqual(['DOC-6']);
    expect(hierarchyWithoutDoc(nested, 'DOC-9')).toEqual(nested);
  });

  it('[web-api:doc-archive-trash-client] the doc comes back on a failure, but not when the refusal says it already left', () => {
    expect(docWriteRollsBack({ ok: true })).toBe(false);
    expect(docWriteRollsBack({ ok: false, reason: 'failed' })).toBe(true);
    expect(docWriteRollsBack({ ok: false, reason: 'not-found' })).toBe(false);
    expect(docWriteRollsBack({ ok: false, reason: 'already-archived' })).toBe(false);
  });
});
