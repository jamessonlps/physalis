import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SESSION_ID, taskId } from './seed/seed';
import * as chatStore from './chat-store';
import { buildAppMutations } from './structure';
import { buildAttachmentActions } from './attachments';
import { buildChatActions } from './chat';
import { buildCommentActions } from './comments';
import { buildContentMutations } from './tags';
import { buildDependencyActions } from './dependencies';
import { buildDocActions } from './docs';
import { buildFavoriteActions } from './favorites';
import { buildImportActions } from './imports';
import { buildListViewActions } from './views';
import { buildOrganizeMutations } from './organize';
import { buildSessionMutations } from './agent-sessions';
import { buildTaskMutations } from './tasks';
import { buildTrashMutations } from './trash';
import { attachmentsOf } from './selectors/task-detail';
import { favoritesOf } from './selectors/lists';
import * as store from './engine/store';
import * as trashStore from './trash-store';
import * as workspace from './engine/workspace';
import { activeViewOf, savedViewsOf } from './engine/views';

const SYNC = 'sync';

type Calls = Record<string, (() => unknown[]) | typeof SYNC>;

function revisionOf(n: number): number {
  const record = store.getState().tasks[taskId(n)];
  if (!record) throw new Error(`TASK-${String(n)} absent`);
  return record.revision;
}

const BACKEND_TO_BRAIN = {
  'backend:to-do': 'brain:to-do',
  'backend:in-progress': 'brain:in-progress',
  'backend:review': 'brain:review',
  'backend:completed': 'brain:completed',
};

const FILE = () => new File(['content'], 'note.txt', { type: 'text/plain' });

const GROUPS: Record<string, { build: () => object; calls: Calls }> = {
  TaskMutations: {
    build: buildTaskMutations,
    calls: {
      update: () => [taskId(107), { priority: 'high' }, revisionOf(107)],
      reorder: () => [taskId(107), { beforeId: null, afterId: null }, revisionOf(107)],
      move: () => [taskId(107), 'backend:in-progress', null, revisionOf(107)],
      create: () => [{ listId: 'backend', title: 'New' }],
      scheduleAgentEdit: SYNC,
    },
  },
  SessionMutations: {
    build: buildSessionMutations,
    calls: {
      hide: SYNC,
      undo: () => [SESSION_ID],
      previewUndo: () => [SESSION_ID],
    },
  },
  AppMutations: {
    build: buildAppMutations,
    calls: {
      createNode: () => ['space', null, 'Brand new space'],
      renameNode: () => ['space', 'sp-personal', 'Another name'],
      moveNode: () => [{ kind: 'space', id: 'sp-personal', parent: null, beforeId: null, afterId: 'sp-physalis', policyChange: null }],
      createConnection: () => [{ name: 'Connection', scopes: ['tasks:write'], places: [{ kind: 'workspace' }], expiresInDays: 30 }],
      updateConnection: () => ['tok-codex', { name: 'Codex', scopes: [], places: [{ kind: 'space', id: 'sp-personal' }] }],
      revokeConnection: () => ['tok-nonexistent'],
      saveProfile: () => [{ name: 'New name', email: 'john@example.com', timeZone: 'Europe/Lisbon' }],
      changePassword: () => ['wrong', 'new'],
      completeOnboarding: () => [{ name: 'Name', email: 'a@example.com', password: 'test-password', workspace: 'Home', timeZone: 'America/Sao_Paulo' }],
      pushRecent: SYNC,
      forgetRecent: SYNC,
    },
  },
  ContentMutations: {
    build: buildContentMutations,
    calls: {
      createTag: () => [{ name: 'new', color: 'blue' }],
      renameTag: () => ['tag-docs', 'documents'],
      setTagColor: () => ['tag-docs', 'red'],
      deleteTag: () => ['tag-no-deadline'],
      setTaskTags: () => [taskId(107), ['tag-docs']],
      setTaskField: () => [taskId(107), 'field-client', { kind: 'text', value: 'Acme' }],
      setRecurrence: () => [taskId(107), null],
      createField: () => [{ name: 'Reviewer', type: 'text', options: [], listIds: ['backend'] }],
      updateField: () => ['field-client', { name: 'End client', type: 'text', options: [], listIds: ['backend'] }],
      deleteField: () => ['field-delivery'],
      applyChecklist: () => [taskId(107), { kind: 'add', title: 'List' }],
    },
  },
  FavoriteActions: {
    build: buildFavoriteActions,
    calls: { setTask: () => [taskId(107), true], setList: () => ['backend', true] },
  },
  CommentActions: {
    build: () => buildCommentActions(taskId(107)),
    calls: { add: () => ['A comment'], edit: () => ['com-nonexistent', 'Edited'], remove: () => ['com-nonexistent'] },
  },
  OrganizeMutations: {
    build: buildOrganizeMutations,
    calls: {
      bulkChange: () => [[{ id: taskId(105), revision: revisionOf(105) }], { patch: { priority: 'high' } }],
      undoBulkChange: () => [[]],
      archive: () => [[taskId(105)]],
      restore: () => [[taskId(105)]],
      move: () => [[taskId(108)], { toListId: 'brain', statusMap: BACKEND_TO_BRAIN }],
      undoMove: () => [[]],
      setParent: () => [taskId(114), 'TASK-107', revisionOf(114)],
      approvePlan: () => ['plan-priorities'],
      rejectPlan: () => ['plan-cleanup'],
    },
  },
  TrashMutations: {
    build: buildTrashMutations,
    calls: {
      delete: () => [taskId(107), revisionOf(107)],
      restore: () => [taskId(107)],
      purge: () => ['task-nonexistent'],
      restoreDoc: () => ['DOC-nonexistent'],
      purgeDoc: () => ['DOC-nonexistent'],
    },
  },
  ChatActions: {
    build: buildChatActions,
    calls: {
      send: () => [null, 'Oi'],
      retry: () => ['c-nonexistent'],
      stop: () => ['c-nonexistent'],
      rename: () => ['c-nonexistent', 'Title'],
      remove: () => ['c-nonexistent'],
      rate: () => ['c-nonexistent', 'm-1', null],
      select: SYNC,
      addContext: SYNC,
      removeContext: SYNC,
      attachFiles: () => [null, [FILE()]],
      rememberOpened: SYNC,
      rememberClosed: SYNC,
      reset: SYNC,
      undoEdit: () => ['c-nonexistent', 'm-1', 'e-1'],
      undoDocAction: () => ['c-nonexistent', 'm-1', 'da-1'],
      undoDocEdit: () => ['c-nonexistent', 'm-1', 'de-1'],
      undoStructureAction: () => ['c-nonexistent', 'm-1', 'sa-1'],
      exportConversation: SYNC,
    },
  },
  DocActions: {
    build: buildDocActions,
    calls: {
      create: () => [{ kind: 'space', id: 'sp-physalis' }],
      rename: () => ['doc-nonexistent', 'Title'],
      restore: () => ['DOC-nonexistent'],
      archive: () => ['DOC-nonexistent'],
      delete: () => ['DOC-nonexistent'],
    },
  },
  ImportActions: { build: buildImportActions, calls: { retryNote: () => ['note-nonexistent'], retryFailed: () => [] } },
  AttachmentActions: {
    build: () => buildAttachmentActions({ kind: 'task', id: taskId(107) }),
    calls: { upload: () => [[FILE()]], retry: () => ['anx-nonexistent'], remove: () => ['anx-nonexistent'] },
  },
  DependencyActions: {
    build: () => buildDependencyActions(taskId(107)),
    calls: { change: () => [{ kind: 'remove', id: 'lk-nonexistent' }] },
  },
  ListViewActions: {
    build: () => buildListViewActions('backend', activeViewOf(store.getState(), 'backend', undefined, 'list')),
    calls: {
      change: SYNC,
      save: () => [],
      discard: SYNC,
      saveAsNew: () => ['New view'],
      create: () => ['board', 'New board'],
      rename: () => ['list', 'Renamed one'],
      duplicate: () => ['list'],
      remove: () => ['nonexistent-view'],
    },
  },
};

beforeEach(() => {
  vi.stubGlobal('window', globalThis);
  vi.useFakeTimers();
  store.resetState();
  trashStore.resetTrash();
  chatStore.resetChat();
});

afterEach(() => {
  workspace.stopAllUploads();
  chatStore.resetChat();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function settled<T>(promise: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(2_000);
  return promise;
}

describe('simulated async writes', () => {
  it('[web:async-writes] each write function of each group returns a Promise, except the screen-only state ones', async () => {
    for (const [name, group] of Object.entries(GROUPS)) {
      const built = group.build();
      expect(Object.keys(built).sort(), name).toEqual(Object.keys(group.calls).sort());
      for (const [fn, call] of Object.entries(group.calls)) {
        const write: unknown = Reflect.get(built, fn);
        if (typeof write !== 'function') throw new Error(`${name}.${fn} is not a function`);
        if (call === SYNC) {
          const direct: unknown = Reflect.apply(write, undefined, syncArgs(name, fn));
          expect(direct, `${name}.${fn} is synchronous`).not.toBeInstanceOf(Promise);
          continue;
        }
        const result: unknown = Reflect.apply(write, undefined, call());
        expect(result, `${name}.${fn} returns a Promise`).toBeInstanceOf(Promise);
        await settled(Promise.resolve(result));
      }
    }
  });

  it('[web:async-writes] creating a tag writes the tag and returns the id', async () => {
    const before = store.getState().tags.length;
    const result = await buildContentMutations().createTag({ name: 'really-urgent', color: 'red' });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.id : '';
    expect(store.getState().tags).toHaveLength(before + 1);
    expect(store.getState().tags.find((tag) => tag.id === id)?.name).toBe('really-urgent');
  });

  it('[web:async-writes] commenting writes the comment to the task', async () => {
    await buildCommentActions(taskId(107)).add('First comment');
    expect(store.getState().comments.filter((comment) => comment.taskId === taskId(107)).map((comment) => comment.bodyMd)).toContain('First comment');
  });

  it('[web:async-writes] archiving takes the subtasks and restoring returns them, in the API\'s shapes', async () => {
    const organize = buildOrganizeMutations();
    const archived = await organize.archive([{ id: taskId(108), revision: revisionOf(108) }]);
    expect(archived.ok).toBe(true);
    const ids = archived.ok ? archived.archived.map((item) => item.id) : [];
    expect(ids).toEqual(expect.arrayContaining([taskId(108), taskId(109)]));
    expect(store.getState().tasks[taskId(108)]?.archived).toBe(true);
    const restored = await organize.restore([taskId(108)]);
    expect(restored.ok && restored.restored.map((item) => item.ref)).toEqual(expect.arrayContaining(['TASK-108', 'TASK-109']));
    expect(store.getState().tasks[taskId(108)]?.archived).toBe(false);
  });

  it('[web:async-writes] moving takes the task and its subtasks to the other list, and the same list is refused', async () => {
    const organize = buildOrganizeMutations();
    const item = { taskId: taskId(108), expectedRevision: revisionOf(108) };
    expect(await organize.move([item], { toListId: 'backend', statusMap: BACKEND_TO_BRAIN })).toEqual({ ok: false, reason: 'same-list' });
    const result = await organize.move([item], { toListId: 'brain', statusMap: BACKEND_TO_BRAIN });
    expect(result.ok && result.moved).toBe(4);
    expect(store.getState().tasks[taskId(109)]?.listId).toBe('brain');
    const undone = await organize.undoMove(result.ok ? result.undo : []);
    expect(undone.ok && undone.restored).toHaveLength(4);
    expect(store.getState().tasks[taskId(109)]?.listId).toBe('backend');
  });

  it('[web:async-writes] reparenting by the parent task\'s ref and promoting with null', async () => {
    const organize = buildOrganizeMutations();
    const task = { id: taskId(114), ref: 'TASK-114' };
    expect(await organize.setParent(task, 'TASK-107', revisionOf(114))).toMatchObject({ ok: true, parentTaskId: taskId(107) });
    expect(store.getState().tasks[taskId(114)]?.parentId).toBe(taskId(107));
    expect(await organize.setParent(task, null, revisionOf(114))).toMatchObject({ ok: true, parentTaskId: null });
    expect(store.getState().tasks[taskId(114)]?.parentId).toBeNull();
  });

  it('[web:async-writes] creating a doc writes the doc to the location and returns the id; a location that does not exist returns not-found', async () => {
    const docs = buildDocActions();
    const created = await docs.create({ kind: 'space', id: 'sp-physalis' });
    expect(created.ok).toBe(true);
    expect(store.getState().docs.some((doc) => created.ok && doc.id === created.id)).toBe(true);
    expect(await docs.create({ kind: 'space', id: 'sp-does-not-exist' })).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:async-writes] renaming a doc writes the title and returns ok', async () => {
    const docs = buildDocActions();
    const created = await docs.create({ kind: 'space', id: 'sp-physalis' });
    if (!created.ok) throw new Error('the doc should have been created');

    expect(await docs.rename(created.id, 'New title')).toEqual({ ok: true });
    expect(store.getState().docs.find((doc) => doc.id === created.id)?.title).toBe('New title');
  });

  it('[web:async-writes] uploading an attachment creates the upload for the owner; with no owner, nothing is created', async () => {
    const before = store.getState().attachments.length;
    await buildAttachmentActions(null).upload([FILE()]);
    expect(store.getState().attachments).toHaveLength(before);
    await buildAttachmentActions({ kind: 'task', id: taskId(107) }).upload([FILE()]);
    const created = store.getState().attachments.find((item) => item.name === 'note.txt' && item.owner.id === taskId(107));
    expect(created?.status).toBe('uploading');
  });

  it('[web:attachments-mock] the owner\'s attachments bring the ready one, the one uploading and the failed one; the downloadUrl comes from the local preview', async () => {
    const owner = { kind: 'task', id: 't-118' } as const;
    const seeded = attachmentsOf(store.getState(), owner.kind, owner.id);
    expect(seeded.map((item) => [item.id, item.status])).toEqual([['anx-1', 'ready'], ['anx-2', 'ready']]);
    for (const item of seeded) expect(item.downloadUrl, item.name).toBe(item.previewUrl);
    expect(seeded.every((item) => item.downloadUrl !== null)).toBe(true);
    expect(attachmentsOf(store.getState(), 'task', 't-104').map((item) => item.downloadUrl)).toEqual([null]);

    const actions = buildAttachmentActions(owner);
    await actions.upload([new File(['end'], 'upload-failure.png', { type: 'image/png' }), new File(['a'], 'ok.png', { type: 'image/png' })]);
    await vi.advanceTimersByTimeAsync(240 * 5);
    const mid = attachmentsOf(store.getState(), owner.kind, owner.id);
    expect(mid.find((item) => item.name === 'upload-failure.png')).toMatchObject({ status: 'failed', error: 'The connection dropped during the upload.' });
    expect(mid.find((item) => item.name === 'ok.png')?.status).toBe('uploading');
    await vi.advanceTimersByTimeAsync(240 * 5);

    const done = attachmentsOf(store.getState(), owner.kind, owner.id);
    const ok = done.find((item) => item.name === 'ok.png');
    expect(ok?.status).toBe('ready');
    expect(ok?.downloadUrl).toMatch(/^blob:/);
    expect(ok?.downloadUrl).toBe(ok?.previewUrl);
    expect(attachmentsOf(store.getState(), 'doc', 't-118')).toEqual([]);
  });

  it('[web:attachments-mock] removing returns ok and takes the attachment out of the owner\'s list, ready, failed or still uploading', async () => {
    const owner = { kind: 'task', id: 't-118' } as const;
    const actions = buildAttachmentActions(owner);
    await actions.upload([new File(['a'], 'failure.txt', { type: 'text/plain' }), new File(['b'], 'kept.txt', { type: 'text/plain' })]);
    await vi.advanceTimersByTimeAsync(240 * 5);
    const ids = (name: string) => attachmentsOf(store.getState(), owner.kind, owner.id).find((item) => item.name === name)?.id ?? '';
    expect(attachmentsOf(store.getState(), owner.kind, owner.id).find((item) => item.name === 'failure.txt')?.status).toBe('failed');

    expect(await actions.remove('anx-1')).toEqual({ ok: true });
    expect(await actions.remove(ids('failure.txt'))).toEqual({ ok: true });
    expect(await actions.remove(ids('kept.txt'))).toEqual({ ok: true });

    expect(attachmentsOf(store.getState(), owner.kind, owner.id).map((item) => item.id)).toEqual(['anx-2']);
    expect(await actions.remove('anx-nonexistent')).toEqual({ ok: true });
  });

  it('[web:async-writes] linking a dependency writes the link; a task with no id returns missing', async () => {
    const before = store.getState().links.length;
    expect(await buildDependencyActions(taskId(114)).change({ kind: 'add', link: 'blocked-by', ref: 'TASK-107' })).toBe('ok');
    expect(store.getState().links).toHaveLength(before + 1);
    expect(await buildDependencyActions(undefined).change({ kind: 'add', link: 'blocked-by', ref: 'TASK-107' })).toBe('missing');
  });

  it('[web:async-writes] sending the question to the chat creates the conversation and returns the id', async () => {
    const id = await buildChatActions().send(null, 'How are the tasks?');
    const conversation = chatStore.getChatState().conversations.find((item) => item.id === id);
    expect(conversation?.messages[0]?.markdown).toBe('How are the tasks?');
  });

  it('[web:async-writes] saving, creating and duplicating a view writes to the storage and returns the view', async () => {
    const listView = activeViewOf(store.getState(), 'backend', undefined, 'list');
    const writes = buildListViewActions('backend', listView);
    const viewOf = (result: Awaited<ReturnType<typeof writes.create>>) => {
      if (!result.ok) throw new Error('the write should have worked');
      return result.view;
    };
    writes.change({ groupBy: 'type' });
    const saved = viewOf(await writes.saveAsNew('By type'));
    expect(saved.name).toBe('By type');
    expect(saved.options.groupBy).toBe('type');
    const created = viewOf(await writes.create('board', 'My board'));
    expect(created.kind).toBe('board');
    const copy = viewOf(await writes.duplicate(created.id));
    expect(copy.name).toBe('My board (copy)');
    expect(await writes.duplicate('nonexistent-view')).toEqual({ ok: false, reason: 'not-found' });
    expect(await writes.rename(created.id, 'Renamed one')).toEqual({ ok: true });
    expect(await writes.remove(copy.id)).toEqual({ ok: true });
    const names = savedViewsOf(store.getState(), 'backend').map((view) => view.name);
    expect(names).toContain('Renamed one');
    expect(names).not.toContain('My board (copy)');
  });

  it('[web:async-writes] saving the view writes the draft as the saved view', async () => {
    const listView = activeViewOf(store.getState(), 'backend', undefined, 'list');
    const writes = buildListViewActions('backend', listView);
    writes.change({ groupBy: 'priority' });
    expect(await writes.save()).toEqual({ ok: true });
    expect(activeViewOf(store.getState(), 'backend', undefined, 'list').options.groupBy).toBe('priority');
  });

  it('[web:async-writes] editing a task writes with the expected revision and returns the conflict of an old revision', async () => {
    const tasks = buildTaskMutations();
    const revision = revisionOf(107);
    const first = await tasks.update(taskId(107), { priority: 'urgent' }, revision);
    expect(first.ok).toBe(true);
    const stale = await tasks.update(taskId(107), { priority: 'none' }, revision);
    expect(stale).toMatchObject({ ok: false, reason: 'conflict' });
    expect(store.getState().tasks[taskId(107)]?.priority).toBe('urgent');
  });

  it('[web:async-writes] the preview of a period that does not exist is not-found, and editing a connection that does not exist too', async () => {
    const sessions = buildSessionMutations();
    expect(await settled(sessions.previewUndo('nonexistent-session'))).toEqual({ ok: false, reason: 'not-found' });
    const app = buildAppMutations();
    expect(await settled(app.updateConnection('tok-nonexistent', { name: 'x', scopes: [], places: [{ kind: 'workspace' }] }))).toEqual({ ok: false, reason: 'not-found' });
  });

  it('[web:async-writes] changing the password with a wrong one returns wrong-password without writing, and the right one writes', async () => {
    const app = buildAppMutations();
    expect(await app.changePassword('wrong', 'new')).toBe('wrong-password');
    expect(await app.changePassword('physalis-2026', 'new-password')).toBe('ok');
    expect(store.getState().account.password).toBe('new-password');
  });
});

describe('simulated favorites and recents', () => {
  it('[web:favorites-mock] favoriting and unfavoriting the list and the task respond ok, and the "Favorites" section follows, with the lists before the tasks', async () => {
    const actions = buildFavoriteActions();
    const ref = store.getState().tasks[taskId(107)]?.ref;
    const kinds = () => favoritesOf(store.getState()).map((item) => item.kind);
    const refs = () => favoritesOf(store.getState()).flatMap((item) => (item.kind === 'task' ? [item.ref] : []));
    const listIds = () => favoritesOf(store.getState()).flatMap((item) => (item.kind === 'list' ? [item.id] : []));

    expect(await actions.setTask(taskId(107), true)).toEqual({ ok: true });
    expect(await actions.setList('brain', true)).toEqual({ ok: true });
    expect(refs()).toContain(ref);
    expect(listIds()).toContain('brain');
    expect(kinds().lastIndexOf('list')).toBeLessThan(kinds().indexOf('task'));
    expect(await actions.setTask(taskId(107), false)).toEqual({ ok: true });
    expect(await actions.setList('brain', false)).toEqual({ ok: true });
    expect(refs()).not.toContain(ref);
    expect(listIds()).not.toContain('brain');
  });

  it('[web:favorites-mock] forgetting a recent removes only the requested task; the one that is not there changes nothing', () => {
    const app = buildAppMutations();
    const status = { id: 's-1', name: 'To do', group: 'not-started' as const };
    app.pushRecent({ kind: 'task', ref: 'TASK-107', title: 'One', status, location: 'Space › List' });
    app.pushRecent({ kind: 'list', id: 'backend' });
    app.pushRecent({ kind: 'task', ref: 'TASK-108', title: 'Two', status, location: 'Space › List' });
    app.forgetRecent('TASK-107');
    app.forgetRecent('TASK-999');
    expect(store.getState().recent.map((item) => (item.kind === 'task' ? item.ref : item.id))).toEqual(['TASK-108', 'backend']);
  });
});

function syncArgs(group: string, fn: string): unknown[] {
  const args: Record<string, unknown[]> = {
    'TaskMutations.scheduleAgentEdit': [taskId(107)],
    'SessionMutations.hide': [],
    'AppMutations.pushRecent': [{ kind: 'list', id: 'backend' }],
    'AppMutations.forgetRecent': ['TASK-107'],
    'ChatActions.select': [{ providerId: 'p', modelId: 'm' }],
    'ChatActions.addContext': [{ kind: 'task', id: 't', label: 'Task', hint: 'TASK-1' }],
    'ChatActions.removeContext': [{ kind: 'task', id: 't', label: 'Task', hint: 'TASK-1' }],
    'ChatActions.rememberOpened': ['new'],
    'ChatActions.rememberClosed': [],
    'ChatActions.reset': [],
    'ChatActions.exportConversation': ['c-nonexistent'],
    'ListViewActions.change': [{ groupBy: 'type' }],
    'ListViewActions.discard': [],
  };
  const found = args[`${group}.${fn}`];
  if (found === undefined) throw new Error(`missing the arguments of ${group}.${fn}`);
  return found;
}
