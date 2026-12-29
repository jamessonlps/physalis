import { m } from '@physalis/i18n';
import type { Actor, Attachment } from '@physalis/ui';

import type { UploadHooks } from './attachments';
import { isApiError } from '../core/errors';

export const MAX_CONCURRENT_UPLOADS = 3;

export interface UploadEntry {
  readonly localId: string;
  readonly file: File;
  readonly status: 'uploading' | 'failed';
  readonly progress: number;
  readonly error: string | null;
  readonly fileId: string | null;
}

export interface UploadQueueDeps<A extends { readonly id: string }> {
  upload: (file: File, hooks: UploadHooks) => Promise<{ readonly id: string }>;
  link: (fileId: string) => Promise<A>;
  discard: (fileId: string) => Promise<void>;
  findLinked: (fileId: string) => Promise<A | null>;
  onLinked: (attachment: A) => void;
  newId: () => string;
}

export interface UploadQueue {
  getState: () => readonly UploadEntry[];
  subscribe: (listener: () => void) => () => void;
  enqueue: (files: readonly File[]) => void;
  retry: (localId: string) => void;
  cancel: (localId: string) => void;
}

const UNKNOWN_FAILURE = m.tasks.uploadFailed;

export function uploadErrorText(error: unknown): string {
  if (!isApiError(error)) return UNKNOWN_FAILURE;
  if (error.status === null) return m.tasks.uploadConnectionLost;
  if (error.status === 413 || error.code === 'payload_too_large') return m.tasks.uploadTooLarge;
  if (error.code === 'storage_unavailable') return m.tasks.uploadStorageUnavailable;
  if (hasIssue(error, 'length_mismatch')) return m.tasks.uploadIncomplete;
  if (hasIssue(error, 'owner_archived')) return m.tasks.uploadItemArchived;
  if (error.kind === 'not-found' && error.resource !== 'file') return m.tasks.itemGone;
  if (error.kind === 'unauthenticated') return m.tasks.uploadSessionExpired;
  if (error.kind === 'rate-limited') return m.tasks.uploadRateLimited;
  return UNKNOWN_FAILURE;
}

function hasIssue(error: unknown, code: string): boolean {
  return isApiError(error) && error.issues.some((issue) => issue.code === code);
}

function isFileGone(error: unknown): boolean {
  return isApiError(error) && error.kind === 'not-found' && error.resource === 'file';
}

function fireAndForget(run: () => Promise<void>): void {
  void new Promise<void>((resolve) => {
    resolve(run());
  }).catch(() => undefined);
}

type Phase = 'waiting' | 'sending' | 'linking' | 'failed';

interface Runtime {
  phase: Phase;
  controller: AbortController | null;
  cancelled: boolean;
}

export function createUploadQueue<A extends { readonly id: string }>(deps: UploadQueueDeps<A>): UploadQueue {
  let entries: readonly UploadEntry[] = [];
  let sending = 0;
  const runtimes = new Map<string, Runtime>();
  const listeners = new Set<() => void>();

  const publish = (next: readonly UploadEntry[]) => {
    entries = next;
    for (const listener of listeners) listener();
  };
  const patch = (localId: string, change: Partial<UploadEntry>) => {
    publish(entries.map((entry) => (entry.localId === localId ? { ...entry, ...change } : entry)));
  };
  const drop = (localId: string) => {
    runtimes.delete(localId);
    publish(entries.filter((entry) => entry.localId !== localId));
  };
  const fail = (localId: string, runtime: Runtime, error: unknown, fileId: string | null) => {
    runtime.phase = 'failed';
    patch(localId, { status: 'failed', error: uploadErrorText(error), fileId });
  };
  const linked = (localId: string, attachment: A) => {
    deps.onLinked(attachment);
    drop(localId);
  };

  const settleLink = async (localId: string, runtime: Runtime, fileId: string, verifyFirst: boolean) => {
    runtime.phase = 'linking';
    try {
      const existing = verifyFirst ? await deps.findLinked(fileId) : null;
      if (existing !== null) {
        linked(localId, existing);
        return;
      }
      try {
        linked(localId, await deps.link(fileId));
      } catch (error) {
        if (hasIssue(error, 'file_already_attached')) {
          const found = await deps.findLinked(fileId);
          if (found === null) {
            fail(localId, runtime, error, fileId);
          } else {
            linked(localId, found);
          }
          return;
        }
        if (hasIssue(error, 'file_not_available') || isFileGone(error)) {
          fail(localId, runtime, error, null);
          return;
        }
        throw error;
      }
    } catch (error) {
      fail(localId, runtime, error, fileId);
    }
  };

  const start = (localId: string, runtime: Runtime, file: File) => {
    const controller = new AbortController();
    runtime.phase = 'sending';
    runtime.controller = controller;
    sending += 1;
    new Promise<{ readonly id: string }>((resolve) => {
      resolve(
        deps.upload(file, {
          signal: controller.signal,
          onProgress: (percent) => {
            if (runtime.phase === 'sending' && !runtime.cancelled) patch(localId, { progress: Math.max(0, Math.min(99, percent)) });
          },
        }),
      );
    }).then(
      (uploaded) => {
        sending -= 1;
        if (runtime.cancelled) {
          fireAndForget(() => deps.discard(uploaded.id));
        } else {
          patch(localId, { progress: 100, fileId: uploaded.id });
          void settleLink(localId, runtime, uploaded.id, false);
        }
        pump();
      },
      (error: unknown) => {
        sending -= 1;
        if (!runtime.cancelled) fail(localId, runtime, error, null);
        pump();
      },
    );
  };

  function pump() {
    for (const entry of entries) {
      if (sending >= MAX_CONCURRENT_UPLOADS) return;
      const runtime = runtimes.get(entry.localId);
      if (runtime?.phase === 'waiting') start(entry.localId, runtime, entry.file);
    }
  }

  return {
    getState: () => entries,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    enqueue: (files) => {
      const created = files.map((file): UploadEntry => ({ localId: deps.newId(), file, status: 'uploading', progress: 0, error: null, fileId: null }));
      for (const entry of created) runtimes.set(entry.localId, { phase: 'waiting', controller: null, cancelled: false });
      publish([...entries, ...created]);
      pump();
    },
    retry: (localId) => {
      const entry = entries.find((item) => item.localId === localId);
      const runtime = runtimes.get(localId);
      if (entry?.status !== 'failed' || runtime === undefined) return;
      if (entry.fileId === null) {
        runtime.phase = 'waiting';
        patch(localId, { status: 'uploading', progress: 0, error: null });
        pump();
        return;
      }
      patch(localId, { status: 'uploading', progress: 100, error: null });
      void settleLink(localId, runtime, entry.fileId, true);
    },
    cancel: (localId) => {
      const entry = entries.find((item) => item.localId === localId);
      const runtime = runtimes.get(localId);
      if (entry === undefined || runtime === undefined || runtime.phase === 'linking') return;
      if (runtime.phase === 'sending') {
        runtime.cancelled = true;
        runtime.controller?.abort();
      }
      drop(localId);
      const { fileId } = entry;
      if (runtime.phase === 'failed' && fileId !== null) fireAndForget(() => deps.discard(fileId));
    },
  };
}

export function mergeAttachments(ready: readonly Attachment[], entries: readonly UploadEntry[], author: Actor, now: string): Attachment[] {
  const local = entries.map(
    (entry): Attachment => ({
      id: entry.localId,
      name: entry.file.name,
      mime: entry.file.type === '' ? 'application/octet-stream' : entry.file.type,
      sizeBytes: entry.file.size,
      status: entry.status,
      progress: entry.progress,
      error: entry.error,
      uploadedBy: author,
      at: now,
      previewUrl: null,
      downloadUrl: null,
    }),
  );
  const seen = new Set<string>();
  return [...ready, ...local].filter((attachment) => {
    if (seen.has(attachment.id)) return false;
    seen.add(attachment.id);
    return true;
  });
}

export function addToList<T extends { readonly id: string }>(list: readonly T[], item: T): T[] {
  return [...list.filter((existing) => existing.id !== item.id), item];
}

export function removeFromList<T extends { readonly id: string }>(list: readonly T[], id: string): T[] {
  return list.filter((item) => item.id !== id);
}
