import { m } from '@physalis/i18n';

import type { AgentSessionChange, AgentSessionTotals } from '#lib/domain';
import { formatList } from '#lib/format';

const KIND_NOUN: Record<AgentSessionChange['kind'], string> = {
  space: m.connections.nounSpace,
  folder: m.connections.nounFolder,
  list: m.connections.nounList,
  task: m.connections.nounTask,
  doc: m.connections.nounDoc,
  tag: m.connections.nounTag,
};

export function actionText(change: Pick<AgentSessionChange, 'action' | 'kind'>): string {
  const item = KIND_NOUN[change.kind];
  switch (change.action) {
    case 'created':
      return m.connections.actionCreated({ item });
    case 'renamed':
      return m.connections.actionRenamed({ item });
    case 'archived':
      return m.connections.actionArchived({ item });
    case 'trashed':
      return m.connections.actionTrashed({ item });
    case 'restored':
      return m.connections.actionRestored({ item });
    case 'moved':
      return change.kind === 'space' ? m.connections.actionReordered : m.connections.actionMoved({ item });
    case 'commented':
      return m.connections.actionCommented;
    case 'updated':
      return m.connections.actionUpdated;
  }
}

export function hasWrites(totals: AgentSessionTotals): boolean {
  return Object.values(totals).some((count) => count > 0);
}

export function writesSummary({ created, updated, commented, renamed, archived, trashed, restored, moved }: AgentSessionTotals): string {
  const parts = [m.connections.createdItems({ count: created }), m.connections.changes({ count: updated })];
  if (commented > 0) parts.push(m.connections.comments({ count: commented }));
  if (renamed > 0) parts.push(m.connections.renames({ count: renamed }));
  if (archived > 0) parts.push(m.connections.archivedDocs({ count: archived }));
  if (trashed > 0) parts.push(m.connections.trashedDocs({ count: trashed }));
  if (restored > 0) parts.push(m.connections.restoredDocs({ count: restored }));
  if (moved > 0) parts.push(m.connections.moves({ count: moved }));
  return formatList(parts);
}
