import { m } from '@physalis/i18n';
import type { HierarchyMoveKind } from '@physalis/ui';

export const MOVE_UNDO_LABEL = m.common.undo;
export const MOVE_UNDONE_TEXT = m.shell.moveUndone;
export const MOVE_FAILED_TITLE = m.shell.moveFailedTitle;

export type MoveRefusalCode = 'folder_too_deep' | 'folder_cycle' | 'folder_outside_space' | 'ai_policy_change_unconfirmed' | 'not_found' | 'order';

const REFUSALS: Record<MoveRefusalCode, string> = {
  folder_too_deep: m.shell.moveTooDeep,
  folder_cycle: m.shell.moveCycle,
  folder_outside_space: m.shell.moveOtherSpace,
  ai_policy_change_unconfirmed: m.shell.movePolicyChanged,
  not_found: m.shell.moveNotFound,
  order: m.shell.moveOrderChanged,
};

export function moveRefusalText(code: MoveRefusalCode): string {
  return REFUSALS[code];
}

export function moveFailureText(traceId: string | null): string {
  return traceId === null ? m.shell.moveFailed : m.shell.moveFailedTrace({ traceId });
}

export function moveToastText(kind: HierarchyMoveKind, destination: string | null): string {
  switch (kind) {
    case 'space':
      return m.shell.spaceReordered;
    case 'folder':
      return destination === null ? m.shell.folderReordered : m.shell.folderMoved;
    case 'list':
      return destination === null ? m.shell.listReordered : m.shell.listMovedTo({ destination });
    case 'doc':
      return destination === null ? m.shell.docReordered : m.shell.docMovedTo({ destination });
  }
}
