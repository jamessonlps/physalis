import type { UndoRename, UndoRenameKind } from '@physalis/contracts';
import { z } from 'zod';
import { RENAME_FOLDER_OPERATION, RENAME_LIST_OPERATION, RENAME_SPACE_OPERATION } from '../../hierarchy/domain/rename-structure.ts';
import { RENAME_DOC_OPERATION } from '../../docs/domain/docs.ts';

export const RENAME_UNDO_KINDS = {
  [RENAME_SPACE_OPERATION]: 'space',
  [RENAME_FOLDER_OPERATION]: 'folder',
  [RENAME_LIST_OPERATION]: 'list',
  [RENAME_DOC_OPERATION]: 'doc',
} as const satisfies Record<string, UndoRenameKind>;

export const RENAME_UNDO_OPERATIONS = [RENAME_SPACE_OPERATION, RENAME_FOLDER_OPERATION, RENAME_LIST_OPERATION, RENAME_DOC_OPERATION] as const;

export interface RenameActivity {
  readonly id: string;
  readonly operation: string;
  readonly itemId: string | null;
  readonly before: unknown;
  readonly after: unknown;
}

const StructureName = z.object({ id: z.uuid(), name: z.string() });
const DocTitle = z.object({ title: z.string() });

export interface RenameStep {
  readonly kind: UndoRenameKind;
  readonly id: string;
  readonly from: string;
  readonly to: string;
}

export function renameStep(activity: Pick<RenameActivity, 'operation' | 'itemId' | 'before' | 'after'>): RenameStep {
  const kind = z.enum(RENAME_UNDO_OPERATIONS).transform((operation) => RENAME_UNDO_KINDS[operation]).parse(activity.operation);
  if (kind === 'doc') return { kind, id: z.uuid().parse(activity.itemId), from: DocTitle.parse(activity.before).title, to: DocTitle.parse(activity.after).title };
  const before = StructureName.parse(activity.before);
  return { kind, id: before.id, from: before.name, to: StructureName.parse(activity.after).name };
}

export function renameKey(kind: UndoRenameKind, id: string): string {
  return `${kind}:${id}`;
}

export function renamedTargets(activities: readonly RenameActivity[]): { readonly kind: UndoRenameKind; readonly id: string }[] {
  const seen = new Map<string, { readonly kind: UndoRenameKind; readonly id: string }>();
  for (const entry of activities) {
    const { kind, id } = renameStep(entry);
    if (!seen.has(renameKey(kind, id))) seen.set(renameKey(kind, id), { kind, id });
  }
  return [...seen.values()];
}

export interface RenameTargetState {
  readonly name: string;
  readonly ref: string | null;
  readonly gone: boolean;
}

export interface PlannedRename {
  readonly kind: UndoRenameKind;
  readonly id: string;
  readonly ref: string | null;
  readonly effect: UndoRename['effect'];
  readonly reason: UndoRename['reason'];
  readonly from: string;
  readonly to: string;
  readonly compensatedActivityId: string;
}

export interface RenameUndoPlan {
  readonly renames: readonly PlannedRename[];
  readonly alreadyUndone: number;
}

export function planRenameUndo(
  activities: readonly RenameActivity[],
  states: ReadonlyMap<string, RenameTargetState>,
  createdByTheSession: ReadonlySet<string>,
  compensated: ReadonlySet<string>,
): RenameUndoPlan {
  const groups = new Map<string, { kind: UndoRenameKind; id: string; first: string; last: string; activityId: string }>();
  for (const entry of activities) {
    const step = renameStep(entry);
    const key = renameKey(step.kind, step.id);
    const known = groups.get(key);
    groups.set(key, { kind: step.kind, id: step.id, first: known === undefined ? step.from : known.first, last: step.to, activityId: entry.id });
  }
  const renames: PlannedRename[] = [];
  let alreadyUndone = 0;
  for (const [key, group] of groups) {
    const state = states.get(key);
    if (state === undefined || createdByTheSession.has(group.id)) continue;
    if (compensated.has(group.activityId)) {
      alreadyUndone += 1;
      continue;
    }
    if (state.gone || group.first === group.last) continue;
    const base = { kind: group.kind, id: group.id, ref: state.ref, from: group.first, to: state.name, compensatedActivityId: group.activityId };
    if (state.name === group.last) renames.push({ ...base, effect: 'restore', reason: 'renamed_by_session' });
    else renames.push({ ...base, effect: 'preserve', reason: 'changed_after_session' });
  }
  return { renames, alreadyUndone };
}
