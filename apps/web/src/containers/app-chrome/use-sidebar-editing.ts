import { m } from '@physalis/i18n';
import { toast, type HierarchyEditing, type HierarchyMoveRequest, type HierarchyTarget } from '@physalis/ui';
import { useNavigate, useParams, useRouterState } from '@tanstack/react-router';
import { useState } from 'react';

import { MOVE_FAILED_TITLE, MOVE_UNDO_LABEL, MOVE_UNDONE_TEXT, moveFailureText } from '../../api/presenters/structure-move';
import { useAppMutations, useLocalOnlySpaceIds } from '../../data/hooks';
import type { AppMutations } from '../../data/hook-types';
import { useDocLifecycle } from '../use-doc-lifecycle';
import { useDocWrites } from '../use-doc-navigation';
import { sectionOf } from './section-of';
import { failureDescription } from '../use-task-actions';

const NOT_RENAMED = { space: m.shell.spaceNotRenamed, folder: m.shell.folderNotRenamed, list: m.shell.listNotRenamed } as const;
const NOT_CREATED = { space: m.shell.spaceNotCreated, folder: m.shell.folderNotCreated, list: m.shell.listNotCreated } as const;
const CREATED = { space: m.shell.spaceCreated, folder: m.shell.folderCreated, list: m.shell.listCreated } as const;
const RENAMED = { space: m.shell.spaceRenamed, folder: m.shell.folderRenamed, list: m.shell.listRenamed } as const;

function runMove(mutations: AppMutations, request: HierarchyMoveRequest, reconfirm: (request: HierarchyMoveRequest) => void, undoing = false, resent = false) {
  mutations
    .moveNode(request)
    .then((result) => {
      if (result.ok) {
        const undo = result.undo;
        if (undoing) {
          toast.success(MOVE_UNDONE_TEXT);
          return;
        }
        toast.success(result.message, {
          ...(result.description === null ? {} : { description: result.description }),
          ...(undo === null ? {} : { action: { label: MOVE_UNDO_LABEL, onClick: () => { runMove(mutations, undo, reconfirm, true); } } }),
        });
        return;
      }
      if (result.reason === 'reconfirm') {
        if (result.request.policyChange !== null) reconfirm(result.request);
        else if (resent) toast.error(MOVE_FAILED_TITLE, { description: moveFailureText(null) });
        else runMove(mutations, result.request, reconfirm, undoing, true);
        return;
      }
      toast.error(MOVE_FAILED_TITLE, { description: result.message });
    })
    .catch(() => {
      toast.error(MOVE_FAILED_TITLE, { description: moveFailureText(null) });
    });
}

export function useSidebarEditing(): HierarchyEditing {
  const mutations = useAppMutations();
  const localOnly = useLocalOnlySpaceIds();
  const [moveReconfirm, setMoveReconfirm] = useState<HierarchyMoveRequest | null>(null);
  const navigate = useNavigate();
  const docWrites = useDocWrites();
  const lifecycle = useDocLifecycle();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const { ref } = useParams({ strict: false });
  const openDoc = sectionOf(pathname) === 'doc' ? (ref ?? null) : null;
  return {
    localOnlySpaceIds: localOnly.state === 'ready' ? localOnly.ids : null,
    localOnlyFailed: localOnly.state === 'error',
    ...(localOnly.state === 'error' ? { onRetryLocalOnly: localOnly.retry } : {}),
    moveReconfirm,
    onMoveReconfirmClose: () => {
      setMoveReconfirm(null);
    },
    onMove: (request) => {
      runMove(mutations, request, setMoveReconfirm);
    },
    onArchiveDoc: (doc) => {
      lifecycle.archive(doc.id, { leave: doc.id === openDoc });
    },
    onDeleteDoc: (doc) => {
      lifecycle.remove(doc.id, { leave: doc.id === openDoc });
    },
    onCreateDoc: (parent: HierarchyTarget) => {
      docWrites.createIn(parent);
    },
    onCreate: ({ kind, parent, name }) => {
      void mutations.createNode(kind, parent, name).then((created) => {
        if (!created.ok) {
          toast.error(NOT_CREATED[kind], {
            description: created.reason === 'not-found' ? m.shell.placeGone : failureDescription(created.traceId),
          });
          return;
        }
        toast.success(CREATED[kind], {
          description: name,
        });
        if (kind === 'list') void navigate({ to: '/lists/$listId/board', params: { listId: created.id } });
      });
    },
    onRename: ({ kind, id, name }) => {
      void mutations.renameNode(kind, id, name).then((renamed) => {
        if (!renamed.ok) {
          toast.error(NOT_RENAMED[kind], {
            description: renamed.reason === 'not-found' ? m.shell.itemGone : failureDescription(renamed.traceId),
          });
          return;
        }
        toast.success(RENAMED[kind], {
          description: name,
        });
      });
    },
  };
}
