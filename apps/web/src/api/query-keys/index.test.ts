import { describe, expect, it } from 'vitest';

import { NO_SEARCH_FILTER_PARAMS, type SearchFilterParams } from '../endpoints/search';
import {
  keysAffectedByAgentWrite,
  keysAffectedByBackupWrite,
  keysAffectedByMoveWrite,
  keysAffectedByStructureWrite,
  keysAffectedByTaskWrite,
  keysAffectedByUndo,
  queryKeys,
} from './index';

const WS = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const OTHER_WS = '9b2f5c1a-0d3e-4b6f-8a7c-2e1d0f9a8b7c';

function workspaceKeys(ws: string) {
  return [
    queryKeys.hierarchy(ws),
    queryKeys.actors(ws),
    queryKeys.list(ws, 'list-1'),
    queryKeys.listTasks(ws, 'list-1', { sort: 'manual' }),
    queryKeys.task(ws, 'TASK-1'),
    queryKeys.subtasks(ws, 'TASK-1'),
    queryKeys.activity(ws, 'TASK-1'),
    queryKeys.myWork(ws, '2026-11-09', '2026-11-08'),
    queryKeys.search(ws, { q: 'café' }),
    queryKeys.hybridSearch(ws, 'café', NO_SEARCH_FILTER_PARAMS),
    queryKeys.connections(ws),
    queryKeys.agentSessions(ws),
    queryKeys.connectionSessions(ws, 'connection-1'),
    queryKeys.connectionSessionsAll(ws),
    queryKeys.agentSession(ws, 'session-1'),
    queryKeys.undoPreview(ws, 'session-1'),
    queryKeys.sessionWrites(ws, 'session-1'),
    queryKeys.backup(ws),
    queryKeys.aiProviders(ws),
    queryKeys.aiPolicies(ws),
    queryKeys.favorites(ws),
    queryKeys.goldenReviewPages(ws, 'pending'),
  ];
}

function startsWith(key: readonly unknown[], prefix: readonly unknown[]): boolean {
  return prefix.every((part, index) => key[index] === part);
}

describe('query keys', () => {
  it('every workspace key starts with the workspace prefix, to invalidate all of its data at once', () => {
    for (const key of workspaceKeys(WS)) expect(startsWith(key, queryKeys.workspace(WS))).toBe(true);
  });

  it('the same request gives the same key, and no key of one workspace serves another', () => {
    expect(workspaceKeys(WS)).toEqual(workspaceKeys(WS));
    const other = workspaceKeys(OTHER_WS);
    for (const [index, key] of workspaceKeys(WS).entries()) expect(key).not.toEqual(other[index]);
    expect(new Set(workspaceKeys(WS).map((key) => JSON.stringify(key))).size).toBe(workspaceKeys(WS).length);
  });

  it('the pages of a list sit under the list, and subtasks and the activity sit under the task', () => {
    expect(startsWith(queryKeys.listTasks(WS, 'list-1', { sort: 'due' }), queryKeys.list(WS, 'list-1'))).toBe(true);
    expect(startsWith(queryKeys.listTasks(WS, 'list-2', { sort: 'due' }), queryKeys.list(WS, 'list-1'))).toBe(false);
    expect(startsWith(queryKeys.listTasks(WS, 'list-1', { sort: 'due' }), queryKeys.listPages(WS, 'list-1'))).toBe(true);
    expect(startsWith(queryKeys.listTasks(WS, 'list-2', { sort: 'due' }), queryKeys.listPages(WS, 'list-1'))).toBe(false);
    expect(startsWith(queryKeys.subtasks(WS, 'TASK-1'), queryKeys.task(WS, 'TASK-1'))).toBe(true);
    expect(startsWith(queryKeys.activity(WS, 'TASK-1'), queryKeys.task(WS, 'TASK-1'))).toBe(true);
    expect(startsWith(queryKeys.undoPreview(WS, 's'), queryKeys.agentSession(WS, 's'))).toBe(true);
    expect(startsWith(queryKeys.sessionWrites(WS, 's'), queryKeys.agentSession(WS, 's'))).toBe(true);
    expect(startsWith(queryKeys.sessionWrites(WS, 'another'), queryKeys.agentSession(WS, 's'))).toBe(false);
  });

  it('[web-api:search-filters] the key of "Search" changes with the text and with each filter, and the searches stay under the searches prefix', () => {
    const filters: SearchFilterParams = { kinds: [], listIds: ['l1'], statusGroups: ['active'], updatedFrom: '2026-11-09T03:00:00.000Z', updatedTo: null };
    const keys = [
      queryKeys.hybridSearch(WS, 'café', NO_SEARCH_FILTER_PARAMS),
      queryKeys.hybridSearch(WS, 'tea', NO_SEARCH_FILTER_PARAMS),
      queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, listIds: filters.listIds }),
      queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, statusGroups: filters.statusGroups }),
      queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, updatedFrom: filters.updatedFrom }),
      queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, updatedTo: '2026-11-10T02:59:59.999Z' }),
    ];

    expect(new Set(keys.map((key) => JSON.stringify(key))).size).toBe(keys.length);
    expect(queryKeys.hybridSearch(WS, 'café', filters)).toEqual(queryKeys.hybridSearch(WS, 'café', { ...filters }));
    for (const key of keys) expect(startsWith(key, queryKeys.searches(WS))).toBe(true);
  });

  it('[web-api:search-web-type] the type of "Search" is part of the key: only tasks, only docs and both are different queries, all under the searches prefix', () => {
    const both = queryKeys.hybridSearch(WS, 'café', NO_SEARCH_FILTER_PARAMS);
    const tasks = queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, kinds: ['task'] });
    const docs = queryKeys.hybridSearch(WS, 'café', { ...NO_SEARCH_FILTER_PARAMS, kinds: ['doc'] });

    expect(new Set([both, tasks, docs].map((key) => JSON.stringify(key))).size).toBe(3);
    for (const key of [both, tasks, docs]) expect(startsWith(key, queryKeys.searches(WS))).toBe(true);
  });

  it('the session (/me) belongs to no workspace: leaving a workspace does not clear it', () => {
    expect(startsWith(queryKeys.me, ['workspace'])).toBe(false);
  });

  it('writing to a task invalidates the lists, the tasks (with subtasks and the activity), "My work", the searches and the hierarchy; connections, periods and actors do not', () => {
    const affected = keysAffectedByTaskWrite(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    for (const key of [
      queryKeys.listTasks(WS, 'list-1', { sort: 'due' }),
      queryKeys.task(WS, 'TASK-1'),
      queryKeys.task(WS, '00000000-0000-4000-8000-000000000001'),
      queryKeys.subtasks(WS, 'TASK-9'),
      queryKeys.activity(WS, 'TASK-9'),
      queryKeys.myWork(WS, '2026-11-09', '2026-11-08'),
      queryKeys.search(WS, { q: 'café' }),
      queryKeys.hierarchy(WS),
      queryKeys.favorites(WS),
    ]) {
      expect(hits(key), JSON.stringify(key)).toBe(true);
    }
    for (const key of [queryKeys.connections(WS), queryKeys.agentSessions(WS), queryKeys.actors(WS), queryKeys.me, queryKeys.task(OTHER_WS, 'TASK-1')]) {
      expect(hits(key), JSON.stringify(key)).toBe(false);
    }
  });

  it('[web:rename-structure] creating or renaming a space, folder or list invalidates the hierarchy, from which the path and the location the screens show come, and only it', () => {
    expect(keysAffectedByStructureWrite(WS)).toEqual([queryKeys.hierarchy(WS)]);
    expect(keysAffectedByStructureWrite(WS).some((key) => key.includes(OTHER_WS))).toBe(false);
  });

  it('[web:connections] creating, editing or revoking a connection invalidates the connections, the periods of each connection (with the undo preview) and the actors; tasks and lists do not', () => {
    const affected = keysAffectedByAgentWrite(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    for (const key of [queryKeys.connections(WS), queryKeys.agentSessions(WS), queryKeys.connectionSessions(WS, 'c-1'), queryKeys.agentSession(WS, 's-1'), queryKeys.undoPreview(WS, 's-1'), queryKeys.sessionWrites(WS, 's-1'), queryKeys.actors(WS)]) {
      expect(hits(key), JSON.stringify(key)).toBe(true);
    }
    for (const key of [queryKeys.task(WS, 'TASK-1'), queryKeys.hierarchy(WS), queryKeys.connections(OTHER_WS), queryKeys.me]) {
      expect(hits(key), JSON.stringify(key)).toBe(false);
    }
  });

  it('[web-api:backup] changing the destination or requesting validation invalidates only the workspace’s backup state', () => {
    expect(keysAffectedByBackupWrite(WS)).toEqual([queryKeys.backup(WS)]);
    const affected = keysAffectedByBackupWrite(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    expect(hits(queryKeys.backup(WS))).toBe(true);
    for (const key of [queryKeys.backup(OTHER_WS), queryKeys.hierarchy(WS), queryKeys.connections(WS), queryKeys.me]) {
      expect(hits(key), JSON.stringify(key)).toBe(false);
    }
  });

  it('undoing a period invalidates what a task write invalidates, the periods and the connections; the actors do not', () => {
    const affected = keysAffectedByUndo(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    for (const key of [
      queryKeys.listTasks(WS, 'list-1', { sort: 'due' }),
      queryKeys.task(WS, 'TASK-1'),
      queryKeys.search(WS, { q: 'café' }),
      queryKeys.hierarchy(WS),
      queryKeys.agentSession(WS, 's-1'),
      queryKeys.undoPreview(WS, 's-1'),
      queryKeys.agentSessions(WS),
      queryKeys.docs(WS),
      queryKeys.docList(WS, { kind: 'list', id: 'list-1' }),
      queryKeys.doc(WS, 'DOC-3'),
      queryKeys.attachments(WS, 'task-1'),
    ]) {
      expect(hits(key), JSON.stringify(key)).toBe(true);
    }
    expect(hits(queryKeys.connections(WS))).toBe(true);
    for (const key of [queryKeys.actors(WS), queryKeys.agentSessions(OTHER_WS), queryKeys.connections(OTHER_WS)]) {
      expect(hits(key), JSON.stringify(key)).toBe(false);
    }
  });

  it('[web:connection-detail] undoing a period renews the list of periods of the connection, with the totals of each one, and the open-period sign', () => {
    const affected = keysAffectedByUndo(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    expect(hits(queryKeys.connectionSessions(WS, 'tok-1'))).toBe(true);
    expect(startsWith(queryKeys.connectionSessions(WS, 'tok-1'), queryKeys.connectionSessionsAll(WS))).toBe(true);
    expect(startsWith(queryKeys.connectionSessions(OTHER_WS, 'tok-1'), queryKeys.connectionSessionsAll(WS))).toBe(false);
    expect(startsWith(queryKeys.agentSession(WS, 's-1'), queryKeys.connectionSessionsAll(WS))).toBe(false);
    expect(hits(queryKeys.connections(WS))).toBe(true);
    expect(hits(queryKeys.connectionSessions(OTHER_WS, 'tok-1'))).toBe(false);
  });

  it('[web-api:move-keys] moving, undoing and reparenting invalidate the lists (origin and destination), the tasks, "My work", the searches and the hierarchy, and nothing about agents or backup', () => {
    const affected = keysAffectedByMoveWrite(WS);
    const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));

    for (const key of [
      queryKeys.listTasks(WS, 'source', { sort: 'manual' }),
      queryKeys.listTasks(WS, 'destination', { sort: 'due' }),
      queryKeys.task(WS, 'TASK-1'),
      queryKeys.subtasks(WS, 'TASK-1'),
      queryKeys.activity(WS, 'TASK-1'),
      queryKeys.myWork(WS, '2026-11-12', '2026-11-08'),
      queryKeys.hybridSearch(WS, 'café', NO_SEARCH_FILTER_PARAMS),
      queryKeys.hierarchy(WS),
    ]) {
      expect(hits(key)).toBe(true);
    }
    for (const key of [queryKeys.actors(WS), queryKeys.connections(WS), queryKeys.agentSessions(WS), queryKeys.backup(WS), queryKeys.hierarchy(OTHER_WS)]) {
      expect(hits(key)).toBe(false);
    }
  });

  it('[web-api:organize-wired] the selection to move sits under the tasks, and the parent candidates sit under the task’s list: every task write or move re-reads them; another selection or another task is another query', () => {
    const selection = queryKeys.moveSubjects(WS, ['a', 'b']);
    const candidates = queryKeys.parentCandidates(WS, 'list', 'a', '');

    for (const affected of [keysAffectedByTaskWrite(WS), keysAffectedByMoveWrite(WS)]) {
      const hits = (key: readonly unknown[]) => affected.some((prefix) => startsWith(key, prefix));
      expect(hits(selection)).toBe(true);
      expect(hits(candidates)).toBe(true);
    }
    expect(queryKeys.moveSubjects(WS, ['a', 'b'])).toEqual(selection);
    expect(queryKeys.moveSubjects(WS, ['a'])).not.toEqual(selection);
    expect(queryKeys.parentCandidates(WS, 'list', 'b', '')).not.toEqual(candidates);
    expect(queryKeys.parentCandidates(OTHER_WS, 'list', 'a', '')).not.toEqual(candidates);
    expect(startsWith(candidates, queryKeys.listPages(WS, 'list'))).toBe(false);
  });
});

describe('[web-api:parent-candidates-search] key for the parent candidates', () => {
  it('[web-api:parent-candidates-search] the key changes with the trimmed text and with the task; spaces around the text do not change the query', () => {
    const base = queryKeys.parentCandidates(WS, 'list', 'a', '');

    expect(queryKeys.parentCandidates(WS, 'list', 'a', 'x')).not.toEqual(base);
    expect(queryKeys.parentCandidates(WS, 'list', 'a', '  x  ')).toEqual(queryKeys.parentCandidates(WS, 'list', 'a', 'x'));
    expect(queryKeys.parentCandidates(WS, 'list', 'a', '   ')).toEqual(base);
    expect(queryKeys.parentCandidates(WS, 'list', 'b', '')).not.toEqual(base);
  });
});

describe('[web-api:chat-web-client] key of the chat catalog', () => {
  it('[web-api:chat-web-client] the chat catalog sits under the chat prefix and does not share cache with "Settings > AI"', () => {
    const key = queryKeys.chatProviders(WS);
    expect(startsWith(key, queryKeys.chat(WS))).toBe(true);
    expect(startsWith(key, queryKeys.workspace(WS))).toBe(true);
    expect(key).not.toEqual(queryKeys.aiProviders(WS));
    expect(startsWith(key, queryKeys.aiProviders(WS))).toBe(false);
    expect(queryKeys.chatProviders(OTHER_WS)).not.toEqual(key);
  });

  it('[web-api:golden-adapter] each tab of the golden set queue is a query, all under the queue prefix, outside the chat prefix', () => {
    const pending = queryKeys.goldenReviewPages(WS, 'pending');
    expect(startsWith(pending, queryKeys.goldenReview(WS))).toBe(true);
    expect(pending).not.toEqual(queryKeys.goldenReviewPages(WS, 'accepted'));
    expect(startsWith(pending, queryKeys.chat(WS))).toBe(false);
  });
});

describe('[web:my-work-week] the key of "My work"', () => {
  it('[web:my-work-week] changes with the day and with the week, and stays under the prefix of all of them', () => {
    const current = queryKeys.myWork(WS, '2026-11-11', '2026-11-08');

    expect(queryKeys.myWork(WS, '2026-11-11', '2026-11-15')).not.toEqual(current);
    expect(queryKeys.myWork(WS, '2026-11-12', '2026-11-08')).not.toEqual(current);
    expect(current.slice(0, queryKeys.myWorkAll(WS).length)).toEqual(queryKeys.myWorkAll(WS));
  });
});
