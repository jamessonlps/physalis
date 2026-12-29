import { m } from '@physalis/i18n';
import type { MoveResult } from '../endpoints/organize';

export function moveRefusalText(result: Exclude<MoveResult, { ok: true }>): string | null {
  switch (result.reason) {
    case 'not-found':
      return m.organize.moveNotFound;
    case 'same-list':
      return m.organize.moveSameList;
    case 'mapping':
      return m.organize.moveMapping;
    case 'conflict':
      return m.organize.moveConflict;
    case 'failed':
      return null;
  }
}

export function undoMoveText(result: { restored: readonly string[]; kept: readonly string[] }): { title: string; description: string | null } {
  if (result.kept.length === 0) return { title: m.organize.moveUndone, description: null };
  const total = result.restored.length + result.kept.length;
  return {
    title: m.organize.partlyRestored({ restored: result.restored.length, total }),
    description: m.organize.othersStayed,
  };
}
