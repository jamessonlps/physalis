import { CHAT_HIERARCHY_NODES_MAX, validation } from '@physalis/contracts';
import { describe, expect, it } from 'vitest';
import { containerHasVisibleChild, type ContainerChildren } from '../../hierarchy/domain/archive-container.ts';
import type { PlaceNames } from '../../hierarchy/domain/list-path.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';
import {
  ChatStructureRequest,
  containerOf,
  createsContainer,
  hierarchyNodesOf,
  refusalAsChangedAfter,
  stillWhereLeft,
  structureActionExportLine,
  structureActionHistoryNote,
  structureCardOf,
  cardPlaces,
  type StoredPlace,
  type StructureActionRow,
  type TreeNode,
} from './chat-structure-actions.ts';

const id = (n: number) => `019a0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const HOUSE = id(1);
const WORK = id(2);
const WORKS = id(10);
const ROOMS = id(11);
const LIST = id(20);
const NODE = id(30);

const NAMES: PlaceNames = {
  spaces: new Map([
    [HOUSE, 'Home'],
    [WORK, 'Work'],
  ]),
  folders: new Map([
    [WORKS, { name: 'Construction', spaceId: HOUSE, pathIds: [WORKS] }],
    [ROOMS, { name: 'Bedrooms', spaceId: HOUSE, pathIds: [WORKS, ROOMS] }],
  ]),
  lists: new Map([[LIST, { name: 'Shopping', spaceId: WORK, folderId: null }]]),
};

const inSpace = (spaceId: string, position = 'a0'): StoredPlace => ({ container: { kind: 'space', id: spaceId }, spaceId, position });
const inFolder = (folderId: string, spaceId = HOUSE, position = 'a0'): StoredPlace => ({ container: { kind: 'folder', id: folderId }, spaceId, position });

const row = (overrides: Partial<StructureActionRow>): StructureActionRow => ({
  id: id(40),
  action: 'move_list',
  nodeId: NODE,
  ref: null,
  name: 'Groceries',
  before: inSpace(HOUSE),
  after: inFolder(WORKS),
  state: 'applied',
  nodeState: 'active',
  ...overrides,
});

describe('rules of the Brain structure actions', () => {
  it('[core:brain-structure-rules] the card of each action: from and to as names of now, reordered, the states', () => {
    expect(structureCardOf(row({}), NAMES)).toEqual({
      actionId: id(40),
      action: 'move_list',
      nodeKind: 'list',
      nodeId: NODE,
      ref: null,
      name: 'Groceries',
      from: ['Home'],
      to: ['Home', 'Construction'],
      reordered: false,
      state: 'applied',
      nodeState: 'active',
    });
    const created = structureCardOf(row({ action: 'create_folder', before: null, after: inFolder(ROOMS) }), NAMES);
    expect([created.nodeKind, created.from, created.to, created.reordered]).toEqual(['folder', null, ['Home', 'Construction', 'Bedrooms'], false]);
    const list = structureCardOf(row({ action: 'create_list', before: null, after: inSpace(WORK) }), NAMES);
    expect([list.nodeKind, list.to]).toEqual(['list', ['Work']]);
    const folder = structureCardOf(row({ action: 'move_folder', before: inSpace(HOUSE), after: inSpace(WORK), nodeState: 'archived', state: 'undone' }), NAMES);
    expect([folder.nodeKind, folder.from, folder.to, folder.nodeState, folder.state]).toEqual(['folder', ['Home'], ['Work'], 'archived', 'undone']);
    const sameFolder = structureCardOf(row({ before: inFolder(WORKS, HOUSE, 'a0'), after: inFolder(WORKS, HOUSE, 'a5') }), NAMES);
    expect(sameFolder.reordered).toBe(true);
    const doc = { action: 'move_doc', ref: 'DOC-4', name: 'Minutes', before: { container: { kind: 'list', id: LIST }, spaceId: WORK, position: 'a0' }, after: inSpace(HOUSE) } as const;
    const moved = structureCardOf(row({ ...doc, nodeState: 'trash' }), NAMES);
    expect([moved.nodeKind, moved.ref, moved.name, moved.from, moved.to, moved.nodeState]).toEqual(['doc', 'DOC-4', 'Minutes', ['Work', 'Shopping'], ['Home'], 'trash']);
    expect(structureCardOf(row({ ...doc, nodeState: 'gone' }), NAMES).name).toBe('DOC-4');
    const space = structureCardOf(row({ action: 'reorder_space', before: { container: null, spaceId: NODE, position: 'a0' }, after: { container: null, spaceId: NODE, position: 'a5' } }), NAMES);
    expect([space.nodeKind, space.from, space.to, space.reordered]).toEqual(['space', null, null, true]);
  });

  it('[core:brain-structure-rules] the places the cards need: both containers, none for a space', () => {
    expect(cardPlaces([row({}), row({ action: 'create_folder', before: null, after: inFolder(ROOMS) }), row({ action: 'reorder_space' }), row({ before: { container: null, spaceId: HOUSE, position: 'a0' } })])).toEqual([
      { kind: 'space', id: HOUSE },
      { kind: 'folder', id: WORKS },
      { kind: 'folder', id: ROOMS },
      { kind: 'folder', id: WORKS },
    ]);
  });

  it('[core:brain-structure-rules] the history notes and the export line, applied and undone', () => {
    const moved = structureCardOf(row({}), NAMES);
    const created = structureCardOf(row({ action: 'create_folder', name: 'Construction', before: null, after: inSpace(HOUSE), state: 'undone' }), NAMES);
    const space = structureCardOf(row({ action: 'reorder_space', name: 'Home' }), NAMES);
    expect(structureActionHistoryNote([moved, created, space])).toBe(
      [
        '[Brain action on the structure: moved list "Groceries" from Home to Home › Construction.]',
        '[Brain action on the structure: created folder "Construction" in Home; undone by the person.]',
        '[Brain action on the structure: reordered space "Home".]',
      ].join('\n'),
    );
    expect(structureActionHistoryNote([])).toBe('');
    expect(structureActionExportLine(moved, 'pt-BR')).toBe('_Ação do Brain: Moveu a lista Groceries de Home para Home › Construction._');
    expect(structureActionExportLine(created, 'pt-BR')).toBe('_Ação do Brain: Criou a pasta Construction em Home (desfeita)._');
    expect(structureActionExportLine(moved, 'en')).toBe('_Brain action: Moved list Groceries from Home to Home › Construction._');
    expect(structureActionExportLine(created, 'en')).toBe('_Brain action: Created folder Construction in Home (undone)._');
    expect(structureActionExportLine(space, 'en')).toBe('_Brain action: Reordered space Home._');
  });

  it('[core:brain-structure-rules] still where the Brain left it: the same container with its space, the same key, not archived', () => {
    const after = inFolder(WORKS, HOUSE, 'a5');
    expect(stillWhereLeft(after, { place: inFolder(WORKS, HOUSE, 'a5'), archived: false })).toBe(true);
    expect(stillWhereLeft(after, { place: inFolder(WORKS, HOUSE, 'a5'), archived: true })).toBe(false);
    expect(stillWhereLeft(after, { place: inFolder(WORKS, HOUSE, 'a6'), archived: false })).toBe(false);
    expect(stillWhereLeft(after, { place: inFolder(ROOMS, HOUSE, 'a5'), archived: false })).toBe(false);
    expect(stillWhereLeft(after, { place: inSpace(HOUSE, 'a5'), archived: false })).toBe(false);
    expect(stillWhereLeft(after, { place: inFolder(WORKS, WORK, 'a5'), archived: false })).toBe(false);
    const space = { container: null, spaceId: HOUSE, position: 'a5' };
    expect(stillWhereLeft(space, { place: space, archived: false })).toBe(true);
    expect(stillWhereLeft(space, { place: inSpace(HOUSE, 'a5'), archived: false })).toBe(false);
  });

  it('[core:brain-structure-rules] the request, the creations, the container and the refusal of the undo body', () => {
    expect(ChatStructureRequest.parse({ action: 'create_list', name: 'Shopping', spaceId: HOUSE })).toEqual({ action: 'create_list', name: 'Shopping', spaceId: HOUSE, folderId: null });
    expect(ChatStructureRequest.safeParse({ action: 'archive_list', listId: LIST }).success).toBe(false);
    expect(createsContainer('create_folder') && createsContainer('create_list')).toBe(true);
    expect(createsContainer('move_folder') || createsContainer('move_list') || createsContainer('move_doc') || createsContainer('reorder_space')).toBe(false);
    expect(containerOf(HOUSE, null)).toEqual({ kind: 'space', id: HOUSE });
    expect(containerOf(HOUSE, WORKS)).toEqual({ kind: 'folder', id: WORKS });
    const refused = refusalAsChangedAfter(new DomainFailure(validation([{ path: ['folderId'], code: 'folder_cycle' }])));
    expect(refused).toBeInstanceOf(DomainFailure);
    expect(refused).toMatchObject({ error: { kind: 'validation', issues: [{ path: ['actionId'], code: 'edit_changed_after' }] } });
    const other = new Error('database');
    expect(refusalAsChangedAfter(other)).toBe(other);
  });

  it('[core:brain-structure-rules] the tree: the path of names in sidebar order, localOnly on the given spaces, and the cut after the paths', () => {
    const tree: TreeNode[] = [
      { kind: 'space', id: HOUSE, name: 'Home', spaceId: HOUSE, parentId: null },
      { kind: 'folder', id: WORKS, name: 'Construction', spaceId: HOUSE, parentId: HOUSE },
      { kind: 'folder', id: ROOMS, name: 'Bedrooms', spaceId: HOUSE, parentId: WORKS },
      { kind: 'list', id: LIST, name: 'Painting', spaceId: HOUSE, parentId: ROOMS },
      { kind: 'space', id: WORK, name: 'Work', spaceId: WORK, parentId: null },
      { kind: 'list', id: NODE, name: 'Loose', spaceId: WORK, parentId: id(99) },
    ];
    const { nodes, truncated } = hierarchyNodesOf(tree, new Set([WORK]));
    expect(truncated).toBe(false);
    expect(nodes.map((node) => [node.kind, node.path, node.localOnly ?? false])).toEqual([
      ['space', ['Home'], false],
      ['folder', ['Home', 'Construction'], false],
      ['folder', ['Home', 'Construction', 'Bedrooms'], false],
      ['list', ['Home', 'Construction', 'Bedrooms', 'Painting'], false],
      ['space', ['Work'], true],
      ['list', ['Loose'], true],
    ]);
    const many: TreeNode[] = Array.from({ length: CHAT_HIERARCHY_NODES_MAX + 1 }, (_, index) => ({ kind: 'space', id: id(1000 + index), name: `E${String(index)}`, spaceId: id(1000 + index), parentId: null }));
    const cut = hierarchyNodesOf(many, new Set());
    expect([cut.nodes.length, cut.truncated]).toEqual([CHAT_HIERARCHY_NODES_MAX, true]);
    expect(hierarchyNodesOf(many.slice(0, CHAT_HIERARCHY_NODES_MAX), new Set()).truncated).toBe(false);
  });

  it('[core:brain-structure-rules] a created container is empty only without a visible child of any kind', () => {
    const none: ContainerChildren = { tasks: [], docs: [], lists: [], folders: [] };
    expect(containerHasVisibleChild('folder', WORKS, none)).toBe(false);
    expect(containerHasVisibleChild('list', LIST, none)).toBe(false);
    expect(containerHasVisibleChild('folder', WORKS, { ...none, folders: [{ id: ROOMS, spaceId: HOUSE, parentFolderId: WORKS }] })).toBe(true);
    expect(containerHasVisibleChild('folder', WORKS, { ...none, lists: [{ id: LIST, spaceId: HOUSE, folderId: WORKS }] })).toBe(true);
    expect(containerHasVisibleChild('folder', WORKS, { ...none, docs: [{ id: NODE, spaceId: null, folderId: WORKS, listId: null }] })).toBe(true);
    expect(containerHasVisibleChild('list', LIST, { ...none, tasks: [{ id: NODE, listId: LIST }] })).toBe(true);
    expect(containerHasVisibleChild('list', LIST, { ...none, docs: [{ id: NODE, spaceId: null, folderId: null, listId: LIST }] })).toBe(true);
    expect(containerHasVisibleChild('folder', WORKS, { ...none, folders: [{ id: WORKS, spaceId: HOUSE, parentFolderId: null }], lists: [{ id: LIST, spaceId: HOUSE, folderId: null }] })).toBe(false);
    expect(containerHasVisibleChild('list', LIST, { ...none, tasks: [{ id: NODE, listId: id(21) }] })).toBe(false);
  });
});
