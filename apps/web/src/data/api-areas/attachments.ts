import { m } from '@physalis/i18n';
import type { Attachment as ApiAttachment } from '@physalis/contracts';
import type { Actor } from '@physalis/ui';
import { skipToken, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { toActor } from '../../api/mappers/actors';
import { addToList, createUploadQueue, mergeAttachments, removeFromList, type UploadEntry, type UploadQueue } from '../../api/workflows/attachment-uploads';
import { discardFile, fetchAttachments, linkAttachment, removeAttachmentOutcome } from '../../api/endpoints/attachments';
import { toAttachment } from '../../api/mappers/attachments';
import { uploadFile } from '../../api/workflows/attachments';
import { fetchDoc } from '../../api/endpoints/docs';
import { keysAffectedByAttachmentWrite, queryKeys } from '../../api/query-keys/index';
import type { AttachmentActions, AttachmentOwner, DataHooks } from '../hook-types';
import { api } from '../source';
import { PENDING, readClock, subscribeClock, success, useActiveWorkspaceId, useActorsQuery, useSelfActorId } from './shared';

const queues = new Map<string, UploadQueue>();

function queueFor(queryClient: QueryClient, workspaceId: string, ownerId: string, taskRef: string | null): UploadQueue {
  const key = `${workspaceId}:${ownerId}`;
  const existing = queues.get(key);
  if (existing !== undefined) return existing;
  const created = createUploadQueue<ApiAttachment>({
    upload: (file, hooks) => uploadFile({}, workspaceId, file, hooks),
    link: (fileId) => linkAttachment(api, workspaceId, ownerId, fileId),
    discard: (fileId) => discardFile(api, workspaceId, fileId),
    findLinked: async (fileId) => (await fetchAttachments(api, workspaceId, ownerId)).find((attachment) => attachment.file.id === fileId) ?? null,
    onLinked: (attachment) => {
      queryClient.setQueryData<ApiAttachment[]>(queryKeys.attachments(workspaceId, ownerId), (list) => (list === undefined ? list : addToList(list, attachment)));
      for (const queryKey of keysAffectedByAttachmentWrite(workspaceId, ownerId, taskRef)) void queryClient.invalidateQueries({ queryKey });
    },
    newId: () => crypto.randomUUID(),
  });
  queues.set(key, created);
  return created;
}

const NO_ENTRIES: readonly UploadEntry[] = [];
const noSubscription = () => () => undefined;
const noEntries = () => NO_ENTRIES;

function useOwner(owner: AttachmentOwner | null) {
  const workspaceId = useActiveWorkspaceId();
  const queryClient = useQueryClient();
  const kind = owner?.kind;
  const ref = owner?.ref;
  const id = owner?.id;
  const doc = useQuery({
    queryKey: queryKeys.doc(workspaceId ?? '', ref ?? ''),
    queryFn: workspaceId === null || kind !== 'doc' || ref === undefined ? skipToken : ({ signal }) => fetchDoc(api, workspaceId, ref, signal),
    select: (found) => found?.id ?? null,
  });
  const ownerId = (kind === 'task' ? id : doc.data) ?? null;
  const taskRef = kind === 'task' ? (ref ?? null) : null;
  const queue = useMemo(
    () => (workspaceId === null || ownerId === null ? null : queueFor(queryClient, workspaceId, ownerId, taskRef)),
    [queryClient, workspaceId, ownerId, taskRef],
  );
  return { workspaceId, ownerId, taskRef, queue, queryClient };
}

export const attachmentHooks: Pick<DataHooks, 'useAttachments' | 'useAttachmentActions'> = {
  useAttachments: (owner) => {
    const { workspaceId, ownerId, queue } = useOwner(owner);
    const selfActorId = useSelfActorId();
    const actors = useActorsQuery();
    const clock = useSyncExternalStore(subscribeClock, readClock, readClock);
    const query = useQuery({
      queryKey: queryKeys.attachments(workspaceId ?? '', ownerId ?? ''),
      queryFn: workspaceId === null || ownerId === null ? skipToken : ({ signal }) => fetchAttachments(api, workspaceId, ownerId, signal),
      meta: { routeOnError: false },
    });
    const entries = useSyncExternalStore(queue?.subscribe ?? noSubscription, queue?.getState ?? noEntries);
    const author = useMemo<Actor>(() => {
      const self = actors.data?.items.find((actor) => actor.id === selfActorId);
      return self === undefined ? { id: selfActorId ?? 'you', name: m.tasks.you, kind: 'human', isCurrentUser: true } : toActor(self, selfActorId);
    }, [actors.data, selfActorId]);
    const ready = useMemo(
      () => (workspaceId === null ? undefined : query.data?.map((attachment) => toAttachment(attachment, workspaceId, selfActorId))),
      [query.data, workspaceId, selfActorId],
    );
    const now = entries.length === 0 ? '' : clock.now;
    return useMemo(() => {
      if (query.status === 'error') return { status: 'error', data: undefined, error: query.error };
      if (ready === undefined) return entries.length === 0 ? PENDING : success(mergeAttachments([], entries, author, now));
      return success(mergeAttachments(ready, entries, author, now));
    }, [query.status, query.error, ready, entries, author, now]);
  },
  useAttachmentActions: (owner) => {
    const { workspaceId, ownerId, taskRef, queue, queryClient } = useOwner(owner);
    const upload = useCallback(
      (files: File[]) => {
        queue?.enqueue(files);
        return Promise.resolve();
      },
      [queue],
    );
    const retry = useCallback(
      (attachmentId: string) => {
        queue?.retry(attachmentId);
        return Promise.resolve();
      },
      [queue],
    );
    const remove = useCallback<AttachmentActions['remove']>(
      async (attachmentId) => {
        if (queue?.getState().some((entry) => entry.localId === attachmentId) === true) {
          queue.cancel(attachmentId);
          return { ok: true };
        }
        if (workspaceId === null || ownerId === null) return { ok: false, reason: 'failed', traceId: null };
        const outcome = await removeAttachmentOutcome(api, workspaceId, ownerId, attachmentId);
        if (outcome.ok) queryClient.setQueryData<ApiAttachment[]>(queryKeys.attachments(workspaceId, ownerId), (list) => (list === undefined ? list : removeFromList(list, attachmentId)));
        await Promise.all(keysAffectedByAttachmentWrite(workspaceId, ownerId, taskRef).map((queryKey) => queryClient.invalidateQueries({ queryKey })));
        return outcome;
      },
      [queue, workspaceId, ownerId, taskRef, queryClient],
    );
    return useMemo<AttachmentActions>(() => ({ upload, retry, remove }), [upload, retry, remove]);
  },
};
