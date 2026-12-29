import {
  formatTime,
  type Actor,
  type AgentSession,
  type AgentSessionChange,
  type PeriodWriteTotal,
  SESSION_WRITE_OPERATIONS,
  type SessionWriteOperation,
  type HierarchyTarget,
  type Connection,
  type PathSegment,
  type SessionTargetPath,
  type UndoImportItem,
} from '@physalis/ui';

import { changeSummary } from '../../../api/presenters/activity';
import { parentPathText } from '../../../api/presenters/paths';
import { labelOfField } from '../engine/activity-fields';
import { undoPlan } from '../engine/store';
import type { AppState, SessionRecord } from '../engine/types';
import { pathOf, actorOf, folderSegments, locationOf } from './base';
import { displayValue } from './task-detail';

export function targetPath(state: AppState, target: HierarchyTarget): PathSegment[] {
  if (target.kind === 'list') return pathOf(state, target.id);
  if (target.kind === 'folder') {
    const folder = state.folders.find((item) => item.id === target.id);
    const space = folder ? state.spaces.find((item) => item.id === folder.spaceId) : undefined;
    return [...(space ? [{ id: space.id, name: space.name, kind: 'space' as const }] : []), ...folderSegments(state, target.id)];
  }
  const space = state.spaces.find((item) => item.id === target.id);
  return space ? [{ id: space.id, name: space.name, kind: 'space' as const }] : [];
}

function operationOf(change: AgentSessionChange): SessionWriteOperation | null {
  if (change.action === 'updated') return change.kind === 'task' ? 'update_task' : null;
  if (change.action === 'commented') return 'add_comment';
  if (change.action !== 'created') return null;
  switch (change.kind) {
    case 'task':
      return 'create_task';
    case 'space':
      return 'create_space';
    case 'folder':
      return 'create_folder';
    case 'list':
      return 'create_list';
    case 'doc':
      return 'create_doc';
    case 'tag':
      return null;
  }
}

export function periodWriteTotals(state: AppState, session: SessionRecord): PeriodWriteTotal[] {
  if (session.writes !== undefined) return session.writes;
  const counts = new Map<SessionWriteOperation, number>();
  for (const change of sessionChanges(state, session.id)) {
    const operation = operationOf(change);
    if (operation !== null) counts.set(operation, (counts.get(operation) ?? 0) + 1);
  }
  return SESSION_WRITE_OPERATIONS.flatMap((operation) => {
    const count = counts.get(operation) ?? 0;
    return count > 0 ? [{ operation, count }] : [];
  });
}

export function sessionView(state: AppState, session: SessionRecord): AgentSession {
  return {
    id: session.id,
    connectionId: session.connectionId,
    name: session.name,
    agent: actorOf(state, session.agentId),
    authorizedBy: actorOf(state, session.authorizedBy),
    state: session.state,
    startedAt: session.startedAt,
    lastWriteAt: session.lastWriteAt,
    endedAt: session.endedAt,
    totals: periodWriteTotals(state, session),
  };
}

export function sessionOf(state: AppState): AgentSession | null {
  const session = state.sessions.find((item) => item.id === state.bannerSessionId);
  return session ? sessionView(state, session) : null;
}

export function sessionsOf(state: AppState, connectionId: string): AgentSession[] {
  return state.sessions
    .filter((session) => session.connectionId === connectionId)
    .sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1))
    .map((session) => sessionView(state, session));
}

export function sessionChanges(state: AppState, sessionId: string): AgentSessionChange[] {
  const changes: AgentSessionChange[] = [];
  for (const record of state.activity) {
    if (record.sessionId !== sessionId) continue;
    const task = state.tasks[record.taskId];
    if (!task) continue;
    if (record.kind === 'created') {
      changes.push({
        id: record.id,
        kind: 'task',
        action: 'created',
        ref: task.ref,
        title: task.title,
        location: locationOf(state, task.listId),
        detail: null,
        at: record.at,
      });
    }
    if (record.kind === 'updated') {
      const detail = changeSummary(
        record.changes.map((change) => ({
          label: labelOfField(change.field),
          from: displayValue(state, task, change.field, change.before),
          to: displayValue(state, task, change.field, change.after),
        })),
      );
      changes.push({
        id: record.id,
        kind: 'task',
        action: 'updated',
        ref: task.ref,
        title: task.title,
        location: locationOf(state, task.listId),
        detail,
        at: record.at,
      });
    }
  }
  for (const container of state.createdContainers) {
    if (container.sessionId !== sessionId) continue;
    const path = container.kind === 'list' ? pathOf(state, container.id) : targetPath(state, { kind: container.kind, id: container.id });
    const node = path[path.length - 1];
    if (!node) continue;
    changes.push({
      id: `c-${container.id}`,
      kind: container.kind,
      action: 'created',
      ref: null,
      title: node.name,
      location: parentPathText(path),
      detail: null,
      at: container.at,
    });
  }
  return changes.sort((a, b) => ((a.at ?? '') < (b.at ?? '') ? 1 : -1));
}

function openPeriodOf(state: AppState, connectionId: string): Connection['openPeriod'] {
  const period = state.sessions.find((session) => session.connectionId === connectionId && session.state === 'open');
  return period ? { id: period.id, startedAt: period.startedAt, lastWriteAt: period.lastWriteAt } : null;
}

export function tokensOf(state: AppState): Connection[] {
  return state.tokens.map((token) => ({
    id: token.id,
    name: token.name,
    kind: 'token',
    client: null,
    agent: actorOf(state, token.agentId),
    createdBy: actorOf(state, token.createdBy),
    scopes: [...token.scopes],
    places: token.places.map((target): SessionTargetPath => (target.kind === 'workspace' ? { target, path: [] } : { target, path: targetPath(state, target) })),
    createdAt: token.createdAt,
    lastUsedAt: token.lastUsedAt,
    expiresAt: token.expiresAt,
    revokedAt: token.revokedAt,
    openPeriod: openPeriodOf(state, token.id),
  }));
}

export function agentsOf(state: AppState): Actor[] {
  return Object.values(state.actors).filter((actor) => actor.kind === 'agent');
}

export function undoItems(state: AppState, sessionId: string): UndoImportItem[] {
  return undoPlan(state, sessionId).flatMap((item) => {
    const task = state.tasks[item.taskId];
    if (!task) return [];
    let detail = '';
    switch (item.effect) {
      case 'archive':
        detail = `Created in the period at ${formatTime(task.createdAt)}`;
        break;
      case 'restore':
        detail = item.restore
          .map((change) => {
            const value = displayValue(state, task, change.field, change.before);
            return value === null ? `Restores ${labelOfField(change.field)}` : `${labelOfField(change.field)} goes back to ${value}`;
          })
          .join('; ');
        detail = detail.charAt(0).toUpperCase() + detail.slice(1);
        break;
      case 'preserve':
        detail = `You changed it afterwards, at ${formatTime(task.updatedAt)}`;
        break;
      case 'conflict':
        detail = 'It has a subtask you created afterwards';
        break;
    }
    return [{ ref: task.ref, title: task.title, effect: item.effect, detail }];
  });
}
