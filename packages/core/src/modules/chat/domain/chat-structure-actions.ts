import {
  CHAT_EDIT_CHANGED_AFTER,
  CHAT_HIERARCHY_NODES_MAX,
  ChatHierarchyNode,
  ChatStructureAction,
  ChatStructureActionKind,
  ChatStructureRequest,
  validation,
  type ParsedChatStructureRequest,
  type ChatDocCardState,
  type ChatStructureNodeKind,
  type Locale,
} from '@physalis/contracts';
import { z } from 'zod';
import { joinNamePath, placeNamePath, type NamedPlace, type PlaceNames } from '../../hierarchy/domain/list-path.ts';
import { DomainFailure } from '../../../shared/domain/index.ts';

export const CHAT_STRUCTURE_ACTION_OPERATION = 'chat_structure_action';

export const UNDO_CHAT_STRUCTURE_ACTION_OPERATION = 'undo_chat_structure_action';

export const STRUCTURE_ACTION_NODE: Readonly<Record<ChatStructureActionKind, ChatStructureNodeKind>> = {
  create_folder: 'folder',
  create_list: 'list',
  move_folder: 'folder',
  move_list: 'list',
  move_doc: 'doc',
  reorder_space: 'space',
};

export { ChatStructureRequest };
export type { ParsedChatStructureRequest };

export function refusalAsChangedAfter(error: unknown): unknown {
  return error instanceof DomainFailure ? new DomainFailure(validation([{ path: ['actionId'], code: CHAT_EDIT_CHANGED_AFTER }])) : error;
}

export function createsContainer(action: ChatStructureActionKind): action is 'create_folder' | 'create_list' {
  return action === 'create_folder' || action === 'create_list';
}

const Container = z.strictObject({ kind: z.enum(['space', 'folder', 'list']), id: z.uuid() });

export const StoredPlace = z.strictObject({ container: Container.nullable(), spaceId: z.uuid(), position: z.string().min(1) });
export type StoredPlace = z.infer<typeof StoredPlace>;

export function containerOf(spaceId: string, folderId: string | null): NamedPlace {
  return folderId === null ? { kind: 'space', id: spaceId } : { kind: 'folder', id: folderId };
}

function sameContainer(a: NamedPlace | null, b: NamedPlace | null): boolean {
  return a === null || b === null ? a === b : a.kind === b.kind && a.id === b.id;
}

export interface NodeNow {
  readonly place: StoredPlace;
  readonly archived: boolean;
}

export function stillWhereLeft(after: StoredPlace, now: NodeNow): boolean {
  if (now.archived) return false;
  return sameContainer(after.container, now.place.container) && after.spaceId === now.place.spaceId && after.position === now.place.position;
}

export interface StructureActionRow {
  readonly id: string;
  readonly action: ChatStructureActionKind;
  readonly nodeId: string;
  readonly ref: string | null;
  readonly name: string;
  readonly before: StoredPlace | null;
  readonly after: StoredPlace;
  readonly state: 'applied' | 'undone';
  readonly nodeState: ChatDocCardState;
}

export function cardPlaces(rows: readonly StructureActionRow[]): NamedPlace[] {
  return rows.flatMap((row) => (row.action === 'reorder_space' ? [] : [row.before?.container, row.after.container].flatMap((place) => (place === null || place === undefined ? [] : [place]))));
}

export function structureCardOf(row: StructureActionRow, names: PlaceNames): ChatStructureAction {
  const path = (place: StoredPlace | null) => (place === null || place.container === null ? null : placeNamePath(place.container, names));
  const reorder = row.action === 'reorder_space';
  return ChatStructureAction.parse({
    actionId: row.id,
    action: row.action,
    nodeKind: STRUCTURE_ACTION_NODE[row.action],
    nodeId: row.nodeId,
    ref: row.ref,
    name: row.nodeState === 'gone' && row.ref !== null ? row.ref : row.name,
    from: reorder ? null : path(row.before),
    to: reorder ? null : path(row.after),
    reordered: reorder || (row.before !== null && sameContainer(row.before.container, row.after.container)),
    state: row.state,
    nodeState: row.nodeState,
  });
}

export const ChatStructureActionResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('applied'), action: ChatStructureAction }),
  z.strictObject({ kind: z.literal('unchanged'), name: z.string().min(1) }),
]);
export type ChatStructureActionResult = z.infer<typeof ChatStructureActionResult>;

export interface TreeNode {
  readonly kind: 'space' | 'folder' | 'list';
  readonly id: string;
  readonly name: string;
  readonly spaceId: string;
  readonly parentId: string | null;
}

export function hierarchyNodesOf(nodes: readonly TreeNode[], localOnlySpaces: ReadonlySet<string>): { readonly nodes: ChatHierarchyNode[]; readonly truncated: boolean } {
  const paths = new Map<string, readonly string[]>();
  const built = nodes.map((node) => {
    const path = [...(node.parentId === null ? [] : (paths.get(node.parentId) ?? [])), node.name];
    paths.set(node.id, path);
    return ChatHierarchyNode.parse({
      kind: node.kind,
      id: node.id,
      spaceId: node.spaceId,
      name: node.name,
      path,
      ...(localOnlySpaces.has(node.spaceId) ? { localOnly: true } : {}),
    });
  });
  return { nodes: built.slice(0, CHAT_HIERARCHY_NODES_MAX), truncated: built.length > CHAT_HIERARCHY_NODES_MAX };
}

const ACTION_TEXT: Readonly<Record<ChatStructureActionKind, string>> = {
  create_folder: 'created folder',
  create_list: 'created list',
  move_folder: 'moved folder',
  move_list: 'moved list',
  move_doc: 'moved doc',
  reorder_space: 'reordered space',
};

function placeText(action: ChatStructureAction): string {
  if (action.to === null) return '';
  const to = joinNamePath(action.to);
  return action.from === null ? ` in ${to}` : ` from ${joinNamePath(action.from)} to ${to}`;
}

function actionLine(action: ChatStructureAction): string {
  const undone = action.state === 'undone' ? '; undone by the person' : '';
  return `[Brain action on the structure: ${ACTION_TEXT[action.action]} "${action.name}"${placeText(action)}${undone}.]`;
}

export function structureActionHistoryNote(actions: readonly ChatStructureAction[]): string {
  return actions.map(actionLine).join('\n');
}

interface StructureActionExportTexts {
  readonly prefix: string;
  readonly action: Readonly<Record<ChatStructureActionKind, string>>;
  readonly inPlace: (to: string) => string;
  readonly movePlace: (from: string, to: string) => string;
  readonly undone: string;
}

const EXPORT_TEXT: Readonly<Record<Locale, StructureActionExportTexts>> = {
  en: {
    prefix: 'Brain action',
    action: {
      create_folder: 'Created folder',
      create_list: 'Created list',
      move_folder: 'Moved folder',
      move_list: 'Moved list',
      move_doc: 'Moved doc',
      reorder_space: 'Reordered space',
    },
    inPlace: (to) => ` in ${to}`,
    movePlace: (from, to) => ` from ${from} to ${to}`,
    undone: ' (undone)',
  },
  'pt-BR': {
    prefix: 'Ação do Brain',
    action: {
      create_folder: 'Criou a pasta',
      create_list: 'Criou a lista',
      move_folder: 'Moveu a pasta',
      move_list: 'Moveu a lista',
      move_doc: 'Moveu o doc',
      reorder_space: 'Reordenou o espaço',
    },
    inPlace: (to) => ` em ${to}`,
    movePlace: (from, to) => ` de ${from} para ${to}`,
    undone: ' (desfeita)',
  },
};

export function structureActionExportLine(action: ChatStructureAction, locale: Locale): string {
  const texts = EXPORT_TEXT[locale];
  const where = action.to === null ? '' : action.from === null ? texts.inPlace(joinNamePath(action.to)) : texts.movePlace(joinNamePath(action.from), joinNamePath(action.to));
  return `_${texts.prefix}: ${texts.action[action.action]} ${action.name}${where}${action.state === 'undone' ? texts.undone : ''}._`;
}
