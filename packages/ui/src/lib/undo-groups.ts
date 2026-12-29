import type { UndoImportItem } from '#lib/domain';

export type UndoGroupKey =
  | 'task-archive'
  | 'task-restore'
  | 'task-preserve'
  | 'task-reminder-past'
  | 'task-conflict'
  | 'comment'
  | 'doc-archive'
  | 'doc-preserve'
  | 'doc-lifecycle-undo'
  | 'doc-lifecycle-preserve'
  | 'doc-text-restore'
  | 'doc-text-preserve'
  | 'container-archive'
  | 'container-preserve'
  | 'rename-restore'
  | 'rename-preserve'
  | 'move-restore'
  | 'move-preserve';

export const UNDO_GROUP_ORDER: readonly UndoGroupKey[] = [
  'task-archive',
  'task-restore',
  'task-preserve',
  'task-reminder-past',
  'task-conflict',
  'comment',
  'doc-archive',
  'doc-preserve',
  'doc-lifecycle-undo',
  'doc-lifecycle-preserve',
  'doc-text-restore',
  'doc-text-preserve',
  'container-archive',
  'container-preserve',
  'rename-restore',
  'rename-preserve',
  'move-restore',
  'move-preserve',
];

export function undoGroupOf(item: UndoImportItem): UndoGroupKey | null {
  const kind = item.kind ?? 'task';
  if (item.variant === 'rename') return item.effect === 'restore' ? 'rename-restore' : 'rename-preserve';
  if (item.variant === 'move') return item.effect === 'restore' ? 'move-restore' : 'move-preserve';
  if (kind === 'comment') return 'comment';
  if (item.variant === 'lifecycle') return item.effect === 'preserve' || item.effect === 'conflict' ? 'doc-lifecycle-preserve' : 'doc-lifecycle-undo';
  if (item.variant === 'text') return item.effect === 'restore' ? 'doc-text-restore' : 'doc-text-preserve';
  if (kind === 'doc') return item.effect === 'archive' ? 'doc-archive' : 'doc-preserve';
  if (kind === 'space' || kind === 'folder' || kind === 'list') return item.effect === 'archive' ? 'container-archive' : 'container-preserve';
  if (item.variant === 'reminder-past') return 'task-reminder-past';
  switch (item.effect) {
    case 'archive':
      return 'task-archive';
    case 'restore':
      return 'task-restore';
    case 'preserve':
      return 'task-preserve';
    case 'conflict':
      return 'task-conflict';
    case 'delete':
      return null;
  }
}
