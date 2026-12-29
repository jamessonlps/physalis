import { toast, type SavedView, type ViewControls, type ViewKind } from '@physalis/ui';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { useEffect } from 'react';
import { m } from '@physalis/i18n';

import type { ViewCreateResult, ViewWriteResult } from '../api/mappers/views';
import { useListViews } from '../data/hooks';
import { failureDescription } from './use-task-actions';

function announceViewFailure(title: string, result: Exclude<ViewWriteResult | ViewCreateResult, { ok: true }>) {
  if (result.reason === 'conflict') {
    toast.error(m.lists.viewConflict);
    return;
  }
  if (result.reason === 'not-found') {
    toast.error(title, { description: m.lists.viewOrListGone });
    return;
  }
  toast.error(title, { description: failureDescription(result.traceId) });
}

export function useListViewControls(listId: string, kind: ViewKind) {
  const { view: openView } = useSearch({ from: '__root__' });
  const state = useListViews(listId, openView, kind);
  const navigate = useNavigate();
  const { active } = state;

  function open(view: SavedView, replace = false) {
    void navigate({
      to: view.kind === 'board' ? '/lists/$listId/board' : '/lists/$listId',
      params: { listId },
      search: (prev) => ({ ...(prev.task ? { task: prev.task } : {}), ...(view.builtIn ? {} : { view: view.id }) }),
      replace,
    });
  }

  const mismatch = active.kind !== kind;
  useEffect(() => {
    if (mismatch) {
      void navigate({
        to: active.kind === 'board' ? '/lists/$listId/board' : '/lists/$listId',
        params: { listId },
        search: (prev) => ({ ...(prev.task ? { task: prev.task } : {}), ...(active.builtIn ? {} : { view: active.id }) }),
        replace: true,
      });
    }
  }, [mismatch, active.id, active.kind, active.builtIn, listId, navigate]);

  const controls: ViewControls = {
    views: state.views,
    activeId: active.id,
    dirty: state.dirty,
    onSave: () => {
      void state.save().then((saved) => {
        if (!saved.ok) {
          announceViewFailure(m.lists.viewNotSaved, saved);
          return;
        }
        toast.success(m.lists.viewSaved, { description: active.name });
      });
    },
    onDiscard: () => {
      state.discard();
      toast(m.lists.changesDiscarded, { description: m.lists.viewBackToSaved({ name: active.name }) });
    },
    onSaveAsNew: (name) => {
      void state.saveAsNew(name).then((created) => {
        if (!created.ok) {
          announceViewFailure(m.lists.viewNotCreated, created);
          return;
        }
        toast.success(m.lists.viewCreated, { description: m.lists.newViewCreated({ name, previous: active.name }) });
        open(created.view);
      });
    },
    onCreate: (viewKind, name) => {
      void state.create(viewKind, name).then((created) => {
        if (!created.ok) {
          announceViewFailure(m.lists.viewNotCreated, created);
          return;
        }
        toast.success(m.lists.viewCreated, { description: name });
        open(created.view);
      });
    },
    onRename: (viewId, name) => {
      void state.rename(viewId, name).then((renamed) => {
        if (!renamed.ok) {
          announceViewFailure(m.lists.viewNotRenamed, renamed);
          return;
        }
        toast.success(m.lists.viewRenamed, { description: name });
      });
    },
    onDuplicate: (viewId) => {
      void state.duplicate(viewId).then((copy) => {
        if (!copy.ok) {
          announceViewFailure(m.lists.viewNotDuplicated, copy);
          return;
        }
        toast.success(m.lists.viewDuplicated, { description: copy.view.name });
        open(copy.view);
      });
    },
    onDelete: (viewId) => {
      const removed = state.views.find((view) => view.id === viewId);
      const origin = viewId === active.id ? state.views.find((view) => view.builtIn && view.kind === kind) : undefined;
      void state.remove(viewId).then((result) => {
        if (!result.ok) {
          announceViewFailure(m.lists.viewNotDeleted, result);
          return;
        }
        toast(m.lists.viewDeleted, { description: removed?.name ?? '' });
        if (origin) open(origin, true);
      });
    },
  };

  return { options: state.options, setOptions: state.change, controls };
}
