import { AgentRoot, FOLDER_MAX_DEPTH, FOLDER_TOO_DEEP } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { chainIds, DomainFailure, placesContain, rootContains, type TargetChain } from '../../../shared/domain/index.ts';
import { assertCanNestFolder, canNestFolder } from '../../hierarchy/domain/create-structure.ts';
import { canonicalRoots, type LocatedRoot } from './connection-places.ts';
import { bottomUpContainers, planContainerUndo, type SessionContainer } from './undo-session.ts';

const uuid = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SPACE = uuid(1);
const TOP = uuid(11);
const MIDDLE = uuid(12);
const BOTTOM = uuid(13);
const SIBLING = uuid(14);
const LIST = uuid(21);

const inBottomList: TargetChain = { spaceId: SPACE, folderIds: [TOP, MIDDLE, BOTTOM], listId: LIST };
const inMiddle: TargetChain = { spaceId: SPACE, folderIds: [TOP, MIDDLE], listId: null };
const inTop: TargetChain = { spaceId: SPACE, folderIds: [TOP], listId: null };
const inSibling: TargetChain = { spaceId: SPACE, folderIds: [SIBLING], listId: null };

const folder = (id: string): AgentRoot => AgentRoot.parse({ kind: 'folder', id });
const space = AgentRoot.parse({ kind: 'space', id: SPACE });
const list = AgentRoot.parse({ kind: 'list', id: LIST });

describe('[core:folder-path-rules] the root, the destination and the undo with subfolders', () => {
  it('[core:folder-path-rules] a root on the top folder reaches the bottom; one on a sibling does not; one at the bottom does not reach its parent', () => {
    expect(chainIds(inBottomList)).toEqual([SPACE, TOP, MIDDLE, BOTTOM, LIST]);
    expect(chainIds({ spaceId: SPACE, folderIds: [], listId: null })).toEqual([SPACE]);

    expect(rootContains(folder(TOP), inBottomList)).toBe(true);
    expect(rootContains(folder(MIDDLE), inBottomList)).toBe(true);
    expect(rootContains(folder(SIBLING), inBottomList)).toBe(false);
    expect(rootContains(folder(BOTTOM), inMiddle)).toBe(false);
    expect(rootContains(folder(MIDDLE), inTop)).toBe(false);
    expect(rootContains(space, inBottomList)).toBe(true);
    expect(rootContains(list, inMiddle)).toBe(false);
  });

  it('[core:folder-path-rules] the reach: inside a place at any level, never in a sibling nor above it', () => {
    expect(placesContain([folder(TOP)], inBottomList)).toBe(true);
    expect(placesContain([folder(SIBLING)], inBottomList)).toBe(false);
    expect(placesContain([folder(BOTTOM)], inMiddle)).toBe(false);
    expect(placesContain([folder(SIBLING), folder(MIDDLE)], inBottomList)).toBe(true);
    expect(placesContain([folder(MIDDLE)], inTop)).toBe(false);
  });

  it('[core:folder-path-rules] the canonical roots drop a root nested in another one, at any level, whatever the order', () => {
    const at = (root: AgentRoot, chain: TargetChain): LocatedRoot => ({ root, chain });
    const top = at(folder(TOP), inTop);
    const middle = at(folder(MIDDLE), inMiddle);
    const bottom = at(folder(BOTTOM), { spaceId: SPACE, folderIds: [TOP, MIDDLE, BOTTOM], listId: null });
    const inList = at(list, inBottomList);
    const sibling = at(folder(SIBLING), inSibling);

    expect(canonicalRoots([inList, bottom, middle])).toEqual([folder(MIDDLE)]);
    expect(canonicalRoots([middle, top, sibling, inList])).toEqual([folder(TOP), folder(SIBLING)]);
    expect(canonicalRoots([bottom, sibling])).toEqual([folder(BOTTOM), folder(SIBLING)]);
  });

  it('[core:folder-path-rules] a folder fits under a parent only below the last level', () => {
    expect(FOLDER_MAX_DEPTH).toBe(4);
    expect([0, 1, 2, 3, 4].map(canNestFolder)).toEqual([true, true, true, true, false]);
    expect(() => {
      assertCanNestFolder([TOP, MIDDLE, BOTTOM]);
    }).not.toThrow();
    let refusal: unknown;
    try {
      assertCanNestFolder([TOP, MIDDLE, BOTTOM, uuid(15)]);
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(DomainFailure);
    expect(refusal instanceof DomainFailure ? refusal.error : null).toEqual({ kind: 'validation', issues: [{ path: ['parentFolderId'], code: FOLDER_TOO_DEEP }] });
  });

  it('[core:folder-path-rules] the undo decides the lists, then the folders from the deepest up, then the spaces', () => {
    const container = (kind: SessionContainer['kind'], id: string, depth: number): SessionContainer => ({
      kind,
      id,
      name: id,
      archived: false,
      activityId: `act-${id}`,
      depth,
    });
    const created = [
      container('space', 's', 0),
      container('folder', 'top', 1),
      container('folder', 'middle', 2),
      container('list', 'l', 0),
      container('folder', 'other-top', 1),
      container('folder', 'bottom', 3),
    ];

    expect(bottomUpContainers(created).map((entry) => entry.id)).toEqual(['l', 'bottom', 'middle', 'top', 'other-top', 's']);
    const plan = planContainerUndo(
      created,
      {
        tasks: [],
        docs: [],
        lists: [{ id: 'l', spaceId: 's', folderId: 'bottom' }],
        folders: [
          { id: 'top', spaceId: 's', parentFolderId: null },
          { id: 'middle', spaceId: 's', parentFolderId: 'top' },
          { id: 'bottom', spaceId: 's', parentFolderId: 'middle' },
          { id: 'other-top', spaceId: 's', parentFolderId: null },
        ],
      },
      new Set(),
      new Set(),
      new Set(),
    );
    expect(plan.containers.map((entry) => [entry.container.id, entry.effect])).toEqual([
      ['l', 'archive'],
      ['bottom', 'archive'],
      ['middle', 'archive'],
      ['top', 'archive'],
      ['other-top', 'archive'],
      ['s', 'archive'],
    ]);
  });
});
